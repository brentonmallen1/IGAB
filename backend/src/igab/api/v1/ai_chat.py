"""The chat panel's endpoints, including the one that streams.

**The streaming endpoint does not use the request's session.** `CommitRoute`
commits inside the handler, before the response is sent, and a
`StreamingResponse` returns the moment it is constructed — so by the time the
generator runs, the request's transaction has already been committed and the
connection is wanted back in a pool of five. Anything the stream wrote would be
committed by the dependency teardown *after* the whole answer was sent, which
is exactly the staleness `api/route.py` is a long essay about.

So: durable writes happen before the response is returned, and the generator
opens its own session, the way `tasks/ai_worker.py` already does.
"""

import json
import logging
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse

from igab.ai import actions as action_rules
from igab.ai import chat as chat_engine
from igab.ai import coach as coach_rules
from igab.ai import memory as memory_rules
from igab.ai import voice as voice_rules
from igab.ai import web as web_rules
from igab.ai.context import AICallContext
from igab.ai.context_window import result_char_budget
from igab.ai.features import FEATURES
from igab.ai.gateway import AIGateway
from igab.ai.history import (
    KEEP_ON_REQUEST,
    HistoryPlan,
    Turn,
    as_messages,
    fill,
    nearly_full,
    plan_history,
    plan_turn,
    tokens_after_summary,
)
from igab.ai.people import mentioned, person_name, render_people
from igab.ai.prompts import render_page_context
from igab.ai.snapshot import budget_snapshot, render_snapshot, snapshot_figures
from igab.ai.summarise import summarise
from igab.ai.tools.context import ToolContext, build_tool_context
from igab.ai.tools.handlers import month_grid
from igab.api.route import CommitRoute
from igab.api.v1.schemas.ai_chat import (
    AICallDetailResponse,
    AICallListResponse,
    AICallResponse,
    ChatMessageResponse,
    ChatRequest,
    ConversationDetailResponse,
    ConversationResponse,
)
from igab.db.models import AIAction, AIConversation, AIMessage, User
from igab.dependencies import BudgetAccess, CurrentUser, SessionDep, get_settings_service
from igab.repositories.ai_chat_repo import AIChatRepository
from igab.services.ai_actions import ActionRepository, ActionService, action_modes
from igab.services.ai_actions import served as served_action
from igab.services.ai_memory import MemoryService, attach_memories, memory_enabled
from igab.services.ai_memory import served as served_memory
from igab.services.ai_service import AIService
from igab.services.settings_service import SettingsService
from igab.services.web_reader import WebReader, reader_for

router = APIRouter(route_class=CommitRoute)

log = logging.getLogger(__name__)


def _turns(
    messages: list[AIMessage],
    writers: dict[uuid.UUID, str],
    proposals: dict[uuid.UUID, list[AIAction]],
) -> list[Turn]:
    """The messages history is planned over: what was said, not tool rows.

    ``writers`` names everyone who has written in the chat. Questions carry
    their writer's name only when there is more than one of them: in a chat
    one person has had to themselves, a name on every line is noise.

    ``proposals`` are the changes each answer proposed. What became of them
    is appended to that answer, because it was decided afterwards by a button
    the model never saw pressed.
    """
    named = writers if len(writers) > 1 else {}

    def said(m: AIMessage) -> str:
        notes = [action_rules.reminder(a.kind, a.params, a.status) for a in proposals.get(m.id, [])]
        return "\n".join([m.content, *notes])

    return [
        Turn(
            seq=m.seq,
            role=m.role,
            content=said(m),
            speaker=named.get(m.user_id) if m.role == "user" and m.user_id else None,
        )
        for m in messages
        if m.role in ("user", "assistant") and m.content
    ]


async def _proposals(
    repo: AIChatRepository, conversation_id: uuid.UUID, messages: list[AIMessage]
) -> dict[uuid.UUID, list[AIAction]]:
    """A conversation's proposed changes, under the answer each was made in.

    A proposal is made before its answer is stored, and that answer can fail
    to be stored at all. One left without an answer is shown under the
    nearest one — the last before it, or the first after — because a change
    that was applied must not be the thing that goes missing from the chat.
    """
    answers = [m for m in messages if m.role == "assistant"]
    by_message: dict[uuid.UUID, list[AIAction]] = {}
    for action in await ActionRepository(repo.session).for_conversation(conversation_id):
        home = action.message_id
        if home is None and answers:
            before = [m for m in answers if m.created_at <= action.created_at]
            home = (before[-1] if before else answers[0]).id
        if home is not None:
            by_message.setdefault(home, []).append(action)
    return by_message


async def _kept(
    repo: AIChatRepository, conversation: AIConversation, messages: list[AIMessage]
) -> dict[uuid.UUID, list[dict]]:
    """What each answer kept in memory and still does, as served."""
    memory = MemoryService(repo.session, budget_id=conversation.budget_id, user_id=None)
    by_message = await memory.for_messages([m.id for m in messages if m.role == "assistant"])
    names = await memory.names([m for found in by_message.values() for m in found])
    return {
        message_id: [served_memory(m, names) for m in found]
        for message_id, found in by_message.items()
    }


async def _chat_turns(
    repo: AIChatRepository, conversation_id: uuid.UUID, messages: list[AIMessage]
) -> tuple[list[Turn], dict[uuid.UUID, str]]:
    """A conversation as the model is to read it, and who wrote in it."""
    writers = await repo.names_of({m.user_id for m in messages if m.user_id})
    return _turns(messages, writers, await _proposals(repo, conversation_id, messages)), writers


@dataclass(frozen=True)
class _Asker:
    """Who is asking, as the prompt needs them: what they are called, how
    direct they like the assistant to be about a purchase, and what has been
    said to the assistant in the part of this chat still in play — what a
    memory has to be made of, and the only place a readable link comes from."""

    name: str
    tone: str | None
    said: list[str]
    #: Their own voice, or None for the household's (`ai/voice.py`).
    voice: str | None = None


async def _history(
    repo: AIChatRepository,
    conversation: AIConversation,
    asker: User,
    message: str,
    window: int,
) -> tuple[HistoryPlan, str, _Asker]:
    """What of the chat the model is sent, who it is told it is talking to,
    and that person as the prompt needs them.

    Sized to the window rather than counted: the newest messages that fit go
    verbatim, and what is older is folded into the running summary — sooner,
    when the last answer measured the chat as nearly full (`plan_turn`).

    Besides the asker, the model is told only about people this message
    mentions or who have written in this chat — see `ai/people.py`.
    """
    turns, writers = await _chat_turns(repo, conversation.id, await repo.messages(conversation.id))
    plan = plan_turn(
        turns,
        summarised_through=conversation.summary_through_seq,
        window=window,
        context_tokens=conversation.context_tokens,
        context_window=conversation.context_window,
    )
    me = person_name(asker.display_name, asker.email)
    members = await repo.member_names(conversation.budget_id)
    household = {uid: name for uid, name in {**members, **writers}.items() if uid != asker.id}
    named = mentioned(message, list(household.values()))
    others = [name for uid, name in household.items() if uid in writers or name in named]
    who = _Asker(
        me,
        asker.coach_tone,
        [t.content for t in plan.keep if t.role == "user"],
        asker.assistant_voice,
    )
    return plan, render_people(me, others, labelled=len(writers) > 1), who


async def _require_ai_enabled(settings: SettingsService) -> None:
    """The master switch, enforced.

    It was read in exactly one function before this and enforced by no
    endpoint, so every AI route ran with AI switched off.
    """
    enabled = (await settings.get("ai_enabled") or "false").lower() == "true"
    if not enabled:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="AI features are switched off. Turn them on in System settings.",
        )


async def _require_installed(ai: AIService, model: str) -> None:
    """Refuse a model the server does not have.

    The panel picks from the installed list, so this only fires for a stale
    tab or a hand-written request — but stored unchecked, the name would sit
    on the conversation and fail every later message in it. An empty list
    means Ollama could not be asked, which the chat call itself reports better.
    """
    installed = {m["name"] for m in await ai.list_models()}
    if installed and model not in installed:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"{model} is not installed on the Ollama server.",
        )


def _client_today(raw: str | None) -> date:
    """The browser's date, or the server's.

    Near midnight these disagree about what "this month" means, and the user's
    clock is the one that decides.
    """
    if raw:
        try:
            return date.fromisoformat(raw.strip()[:10])
        except ValueError:
            pass
    return datetime.now(UTC).date()


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def _title_from(message: str) -> str:
    cleaned = " ".join(message.split())
    return cleaned[:80] if len(cleaned) <= 80 else cleaned[:77] + "…"


async def _conversation_for(
    repo: AIChatRepository,
    ai: AIService,
    body: ChatRequest,
    budget_id: uuid.UUID,
    user_id: uuid.UUID,
) -> AIConversation:
    """The conversation this message belongs to, new or existing, with the
    model the user picked for it written on. Refuses before creating anything."""
    if body.model is not None:
        await _require_installed(ai, body.model)
    if body.conversation_id is not None:
        conversation = await repo.get_conversation(body.conversation_id, budget_id)
        if conversation is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="No such conversation"
            )
    else:
        conversation = await repo.create_conversation(budget_id, user_id, _title_from(body.message))
    if body.model is not None:
        conversation.model = body.model
    return conversation


async def _coach(ai: AIService, asker: _Asker, modes: dict, remembers: bool) -> str:
    """The coaching paragraph, when this is a conversation in which a
    purchase is being weighed and coaching is switched on. Empty otherwise."""
    settings = ai.settings
    if (await settings.get(coach_rules.SETTING_ENABLED) or "true").lower() != "true":
        return ""
    on_links = (await settings.get(coach_rules.SETTING_ON_LINKS) or "false").lower() == "true"
    if not coach_rules.coaching(asker.said, on_links=on_links):
        return ""
    # The household's own opening and questions, when they have edited them,
    # the opening through the one prompt path every prompt takes; the rules
    # that keep it honest are added whatever they say.
    intro = await ai._prompt("ai_prompt_coach", {"name": asker.name})
    questions = await settings.get("ai_prompt_coach_questions")
    return "\n\n" + coach_rules.render_coach(
        asker.tone or coach_rules.DEFAULT_TONE,
        asker.name,
        can_propose_wish=modes.get("add_wish", "never") != "never",
        can_remember=remembers,
        intro=intro,
        questions=coach_rules.parse_questions(questions),
    )


async def _system_prompt(
    ai: AIService,
    body: ChatRequest,
    page_context: dict | None,
    supports_tools: bool,
    people: str,
    asker: _Asker,
) -> tuple[str, dict[str, action_rules.Mode], bool, WebReader | None]:
    """The system prompt, each kind of change's mode for this turn, whether
    the household's memory is on, and the reader for a link the person
    pasted, when link reading is on and they have pasted one.

    Together because the second decides part of the first: the model is told
    about proposing changes only when the household allows some, and it is
    given exactly the tools that paragraph names.
    """
    system = await ai._prompt(
        "ai_prompt_chat_system",
        {
            "today": _client_today(body.client_today).isoformat(),
            "page_context": render_page_context(page_context),
        },
    )
    # Appended rather than a placeholder in the editable prompt, so a
    # household that has rewritten that prompt is still told who is asking,
    # and how they like to be spoken to.
    system += "\n\n" + people
    modes = await action_modes(ai.settings)
    # Said last of all, so no paragraph after it (the coach's above all) can
    # talk over it.
    household = await ai.settings.get(voice_rules.SETTING_DEFAULT)
    voice = voice_rules.render_voice(voice_rules.voice_or_default(asker.voice, household))
    if not supports_tools:
        system += (
            "\n\nYou have NO tools in this conversation, so you cannot look "
            "anything up. Say so plainly rather than guessing at figures."
        )
        # No tools at all: nothing can be proposed. What is remembered is
        # still shown; `_add_memory` leaves out the part about keeping more.
        return (
            system + "\n\n" + voice,
            dict.fromkeys(modes, "never"),
            await memory_enabled(ai.settings),
            None,
        )
    allowed = action_rules.render_actions(modes)
    remembers = await memory_enabled(ai.settings)
    # Last, so it is what the model has read most recently: how to conduct
    # this particular conversation, when it is one about buying something.
    coach = await _coach(ai, asker, modes, remembers)
    # Told of the link reader only on a turn that has one: see `reader_for`.
    reader = await reader_for(ai.settings, asker.said)
    links = "\n\n" + web_rules.render_web() if reader else ""
    prompt = system + ("\n\n" + allowed if allowed else "") + coach + links
    return prompt + "\n\n" + voice, modes, remembers, reader


async def _add_memory(
    system: dict, tool_ctx: ToolContext, memory: MemoryService | None, can_keep: bool
) -> list[float]:
    """Put the newest of the household's memory in the system message, and
    hand the tools the means to add to it. Returns the prices in it, as a
    source for the figure check: "the desk you priced at $350" is something
    they told it.

    Nothing at all when memory is switched off. ``can_keep`` is whether this
    model can call tools: one that cannot is still shown what is remembered,
    and told nothing about keeping more.

    A failure costs the memory, never the answer — all of it. The tools that
    keep things are only offered together with the paragraph that says what
    may be kept, so when that paragraph could not be written the tools are
    withdrawn with it.
    """
    tool_ctx.memory = None
    if memory is None:
        return []
    try:
        shown, more = await memory.for_prompt()
    except Exception:
        log.exception("Could not read the chat's memory")
        await tool_ctx.session.rollback()
        return []
    if can_keep:
        tool_ctx.memory = memory
        system["content"] += "\n\n" + memory_rules.render_keeping()
    notes = memory_rules.render_memories(shown, more=more)
    if notes:
        system["content"] += "\n\n" + notes
    return [float(m.amount) for m in shown if m.amount is not None]


async def _tool_context(
    session: Any,
    budget_id: uuid.UUID,
    today: date,
    reader: WebReader | None,
    said: list[str],
) -> ToolContext:
    """The turn's tools, with the means to read a pasted link when the turn
    was given one — and only then, so the tool exists exactly where the
    prompt says it does — and what the person has said, where a link they
    discussed is found."""
    tool_ctx = await build_tool_context(session, budget_id, today)
    tool_ctx.web = reader
    tool_ctx.said = tuple(said)
    return tool_ctx


async def _prepare_turn(
    system: dict,
    tool_ctx: ToolContext,
    result_max_chars: int,
    asker: str,
    actions: ActionService,
    memory: MemoryService | None,
    can_keep: bool,
) -> list[list[float]]:
    """Settle what the turn needs before the model is called: size the
    lookups' results to the window, hand the tools the means to propose a
    change, and append this month's snapshot to the system message. Returns
    the snapshot's figures, as a source for the answer's figure check.

    Read on every message rather than once per chat, so money moved between two
    questions is seen by the second. It is the summary the budget page loads.

    A failure here costs the snapshot, never the answer: the model can still
    look the month up. The rollback matters — a failed statement leaves the
    transaction aborted, and every lookup after it would fail too.
    """
    tool_ctx.result_max_chars = result_max_chars
    tool_ctx.asker = asker
    tool_ctx.asker_id = actions.user_id
    # Only when the household allows some change. Without it the tools that
    # propose one do not exist for this turn, by name or otherwise.
    tool_ctx.actions = actions if action_rules.offered(actions.modes) else None
    prices = await _add_memory(system, tool_ctx, memory, can_keep)
    # A source only when it holds something: an empty one would still count
    # as a lookup the answer had to draw on.
    given = [prices] if prices else []
    started = time.monotonic()
    try:
        grid = await month_grid(tool_ctx, tool_ctx.today.replace(day=1))
    except Exception:
        log.exception("Could not read the budget snapshot for the chat")
        await tool_ctx.session.rollback()
        return given
    snapshot = budget_snapshot(grid, asker=asker)
    system["content"] += "\n\n" + render_snapshot(snapshot)
    log.debug("Chat budget snapshot read in %d ms", (time.monotonic() - started) * 1000)
    return [*given, snapshot_figures(snapshot)]


@router.post("/{budget_id}/ai/chat")
async def chat(
    budget_id: BudgetAccess,
    body: ChatRequest,
    current_user: CurrentUser,
    session: SessionDep,
    settings: Annotated[SettingsService, Depends(get_settings_service)],
) -> StreamingResponse:
    """Ask a question and stream the answer as typed events."""
    await _require_ai_enabled(settings)

    ai = AIService(session, settings)
    repo = AIChatRepository(session)
    conversation = await _conversation_for(repo, ai, body, budget_id, current_user.id)

    page_context = body.page_context.model_dump(mode="json") if body.page_context else None
    await repo.add_message(
        conversation.id,
        role="user",
        content=body.message,
        page_context=page_context,
        user_id=current_user.id,
    )
    model, _ = await ai._resolve_chat_model(conversation.model)
    client = await ai.gateway.client(model=model)
    caps = await ai._capabilities(client)
    # None means the server is too old to say. Unlike the vision path, which
    # lets a background job try and retry, an unknown here would surface as an
    # error mid-stream in front of the user — so it declines instead.
    supports_tools = bool(caps and "tools" in caps)
    think = await ai._resolve_think(client)
    # The window is stated on every call. Ollama's default is small enough
    # that a month grid plus the tool schema overflowed it, and an overflow
    # is truncated from the front — the system prompt goes first.
    num_ctx, _ = await ai.context_window(client)
    options = await ai._merged_options(client, vision=False)
    window = int(options.get("num_ctx") or num_ctx)
    result_max_chars = result_char_budget(window)
    plan, people, asker = await _history(repo, conversation, current_user, body.message, window)
    summary = conversation.summary
    quiet = await ai._never_think(client)
    timeout = float(await settings.get("ai_chat_timeout_s") or "120")

    system, modes, remembers, reader = await _system_prompt(
        ai, body, page_context, supports_tools, people, asker
    )

    conversation_id, user_id = conversation.id, current_user.id
    today = _client_today(body.client_today)

    async def stream():
        from igab.ai import call_log
        from igab.db.session import AsyncSessionLocal

        outcome = chat_engine.ChatOutcome()
        gateway = AIGateway(settings)
        persisted = False
        yield _sse(
            "start",
            {
                "conversation_id": str(conversation_id),
                "tools": supports_tools,
                "model": model,
                # How much it may do, as of this message: the panel's standing
                # line follows it, so a member whose copy of the settings is
                # minutes old is not left reading a promise that has lapsed.
                "trust": action_rules.trust(modes),
            },
        )
        running = summary
        if plan.overflow:
            # Said before it starts: this is a model call in front of the
            # answer, and a silent pause reads as the panel having hung.
            yield _sse("summarising", {})
            running = await _fold(
                conversation_id,
                budget_id,
                plan,
                summary,
                gateway=gateway,
                client=client,
                think=quiet,
                options=options,
                timeout=timeout,
            )
            yield _sse("summarised", {"ok": running != summary})
        messages = [{"role": "system", "content": system}, *as_messages(plan.keep, running)]
        try:
            # Its own session: the request's has been committed and handed back.
            async with AsyncSessionLocal() as stream_session:
                tool_ctx = await _tool_context(stream_session, budget_id, today, reader, asker.said)
                given = await _prepare_turn(
                    messages[0],
                    tool_ctx,
                    result_max_chars,
                    asker.name,
                    ActionService(
                        stream_session,
                        budget_id=budget_id,
                        conversation_id=conversation_id,
                        user_id=user_id,
                        modes=modes,
                    ),
                    MemoryService(
                        stream_session,
                        budget_id=budget_id,
                        user_id=user_id,
                        said=asker.said,
                    )
                    if remembers
                    else None,
                    supports_tools,
                )
                async for event in chat_engine.run_turn(
                    gateway=gateway,
                    client=client,
                    tool_ctx=tool_ctx,
                    messages=messages,
                    context=AICallContext(
                        feature="chat",
                        budget_id=budget_id,
                        conversation_id=conversation_id,
                    ),
                    use_tools=supports_tools,
                    think=think,
                    options=options,
                    timeout=timeout,
                    outcome=outcome,
                    given=given,
                    actions=action_rules.tool_names(action_rules.offered(modes)),
                    # Offered only where the paragraph about what may be
                    # kept was written; see `_add_memory`.
                    memory=tool_ctx.memory is not None,
                    web=reader is not None,
                ):
                    # The reading and the verdict ride with the count, so
                    # the panel neither divides nor holds a threshold.
                    extra = (
                        _reading(_context_tokens(outcome), window) if event.type == "usage" else {}
                    )
                    yield _sse(event.type, {**event.data, **extra})

            # The normal path, where awaiting and yielding both still work.
            message_id = await _persist_answer(conversation_id, outcome, window)
            persisted = True
            yield _sse("done", {"message_id": str(message_id) if message_id else None})
        finally:
            # This also runs while the generator is being closed after a client
            # disconnect, where an `await` re-raises and a `yield` raises
            # outright. So nothing here may do either: every write is enqueued.
            for result in outcome.call_results:
                call_log.submit(result)
            if not persisted:
                # The user closed the panel mid-answer. What the model had
                # already said is still worth keeping.
                call_log.enqueue(
                    _persist_answer(conversation_id, outcome, window),
                    what="interrupted chat answer",
                )

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


async def _fold(
    conversation_id: uuid.UUID,
    budget_id: uuid.UUID,
    plan: HistoryPlan,
    summary: str | None,
    *,
    gateway: AIGateway,
    client: Any,
    think: bool | None,
    options: dict,
    timeout: float,
) -> str | None:
    """Fold the messages that no longer fit into the running summary, store
    it, and return it.

    A failed summary never fails the turn. The old summary comes back, the
    overflow simply is not sent this time, and nothing is stored — so the next
    message tries again with the same span.
    """
    from igab.db.session import AsyncSessionLocal

    try:
        folded = await summarise(
            gateway=gateway,
            client=client,
            turns=plan.overflow,
            previous=summary,
            context=AICallContext(
                feature="chat_summary", budget_id=budget_id, conversation_id=conversation_id
            ),
            think=think,
            options=options,
            timeout=timeout,
        )
        async with AsyncSessionLocal() as session:
            conversation = await session.get(AIConversation, conversation_id)
            if conversation is not None:
                _store_summary(conversation, plan, folded)
                await session.commit()
        return folded
    except Exception:
        log.exception("ai: could not summarise the older part of a chat")
        return summary


def _store_summary(conversation: AIConversation, plan: HistoryPlan, folded: str) -> None:
    """Record a new running summary on its conversation.

    The one place this is written. The automatic path used to leave the fill
    reading alone while the requested one lowered it, so a chat summarised
    because it was nearly full went on being measured as nearly full — and
    would have been summarised again on the very next message.
    """
    conversation.summary = folded
    conversation.summary_through_seq = plan.overflow[-1].seq
    conversation.context_tokens = tokens_after_summary(
        conversation.context_tokens, plan.overflow, folded
    )


def _reading(context_tokens: int | None, context_window: int | None) -> dict[str, Any]:
    """How full a chat is and whether that is nearly full, as served."""
    return {
        "fill": fill(context_tokens, context_window),
        "nearly_full": nearly_full(context_tokens, context_window),
    }


def _facts(conversation: AIConversation, names: dict[uuid.UUID, str]) -> dict[str, Any]:
    """The fields every served conversation carries (`ConversationFacts`)."""
    return {
        "id": conversation.id,
        "title": conversation.title,
        "created_at": conversation.created_at,
        "updated_at": conversation.updated_at,
        "user_id": conversation.user_id,
        "user_name": names.get(conversation.user_id) if conversation.user_id else None,
        "model": conversation.model,
        **_reading(conversation.context_tokens, conversation.context_window),
    }


def _context_tokens(outcome: chat_engine.ChatOutcome) -> int | None:
    """What the last round trip cost: everything the model was sent plus what
    it wrote, by its own count. The last round, because that is the one that
    carried the whole turn — the system prompt, the history and every lookup."""
    for result in reversed(outcome.call_results):
        if result.prompt_tokens is not None:
            return result.prompt_tokens + (result.completion_tokens or 0)
    return None


async def _persist_answer(
    conversation_id: uuid.UUID, outcome: chat_engine.ChatOutcome, window: int
) -> uuid.UUID | None:
    """Write the assistant turn, in a session of its own.

    A dropped stream is a lost turn by design: the message is written once, at
    the end, so a half-written answer never lands looking complete.
    """
    from igab.db.session import AsyncSessionLocal

    if not outcome.content and not outcome.tool_invocations:
        return None
    try:
        async with AsyncSessionLocal() as session:
            repo = AIChatRepository(session)
            message = await repo.add_message(
                conversation_id,
                role="assistant",
                content=outcome.content,
                thinking=outcome.thinking,
                thinking_ms=outcome.thinking_ms or None,
                tool_calls=[t.as_record() for t in outcome.tool_invocations] or None,
                # Kept with the message: reopening a conversation tomorrow
                # should show the same verdict it showed when it was written.
                grounding=outcome.grounding.as_record() if outcome.grounding else None,
            )
            # The proposals were made before this answer had an id.
            await ActionRepository(session).attach(
                [uuid.UUID(a["id"]) for a in outcome.actions], message.id
            )
            await attach_memories(
                session, [uuid.UUID(m["id"]) for m in outcome.memories], message.id
            )
            conversation = await session.get(AIConversation, conversation_id)
            if conversation is not None:
                # Bumped by hand: the assistant turn is written in a session of
                # its own, so the parent's onupdate never fires.
                conversation.updated_at = datetime.now(UTC)
                measured = _context_tokens(outcome)
                if measured is not None:
                    conversation.context_tokens = measured
                    conversation.context_window = window
            await session.commit()
            return message.id
    except Exception:
        log.exception("ai: could not persist chat answer")
        return None


@router.get("/{budget_id}/ai/conversations", response_model=list[ConversationResponse])
async def list_conversations(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[ConversationResponse]:
    repo = AIChatRepository(session)
    rows, _ = await repo.list_conversations(budget_id, limit=limit)
    counts = await repo.message_counts([c.id for c in rows])
    names = await repo.names_of({c.user_id for c in rows if c.user_id})
    return [
        ConversationResponse(**_facts(c, names), message_count=counts.get(c.id, 0)) for c in rows
    ]


@router.get(
    "/{budget_id}/ai/conversations/{conversation_id}",
    response_model=ConversationDetailResponse,
)
async def get_conversation(
    budget_id: BudgetAccess,
    conversation_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
) -> ConversationDetailResponse:
    repo = AIChatRepository(session)
    conversation = await repo.get_conversation(conversation_id, budget_id)
    if conversation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such conversation")
    return await _detail(repo, conversation, await repo.messages(conversation_id))


async def _detail(
    repo: AIChatRepository, conversation: AIConversation, messages: list[AIMessage]
) -> ConversationDetailResponse:
    through = conversation.summary_through_seq
    people = {m.user_id for m in messages if m.user_id} | (
        {conversation.user_id} if conversation.user_id else set()
    )
    names = await repo.names_of(people)
    proposals = await _proposals(repo, conversation.id, messages)
    kept = await _kept(repo, conversation, messages)
    return ConversationDetailResponse(
        **_facts(conversation, names),
        summary=conversation.summary,
        summarised_through_message_id=next(
            (m.id for m in messages if through is not None and m.seq == through), None
        ),
        messages=[
            ChatMessageResponse(
                id=m.id,
                role=m.role,
                content=m.content,
                thinking=m.thinking,
                thinking_ms=m.thinking_ms,
                tool_calls=m.tool_calls,
                grounding=m.grounding,
                created_at=m.created_at,
                ai_call_id=m.ai_call_id,
                user_id=m.user_id,
                user_name=names.get(m.user_id) if m.user_id else None,
                actions=[served_action(a) for a in proposals.get(m.id, [])],
                memories=kept.get(m.id, []),
            )
            for m in messages
        ],
    )


@router.post(
    "/{budget_id}/ai/conversations/{conversation_id}/summarise",
    response_model=ConversationDetailResponse,
)
async def summarise_conversation(
    budget_id: BudgetAccess,
    conversation_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    settings: Annotated[SettingsService, Depends(get_settings_service)],
) -> ConversationDetailResponse:
    """Summarise everything but the last exchange now, rather than waiting
    for the chat to fill. A chat with nothing older than that is returned as
    it is."""
    await _require_ai_enabled(settings)
    repo = AIChatRepository(session)
    conversation = await repo.get_conversation(conversation_id, budget_id)
    if conversation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such conversation")
    messages = await repo.messages(conversation_id)
    plan = plan_history(
        (await _chat_turns(repo, conversation_id, messages))[0],
        summarised_through=conversation.summary_through_seq,
        budget_tokens=0,
        keep_at_least=KEEP_ON_REQUEST,
    )
    if not plan.overflow:
        return await _detail(repo, conversation, messages)

    ai = AIService(session, settings)
    model, _ = await ai._resolve_chat_model(conversation.model)
    client = await ai.gateway.client(model=model)
    try:
        folded = await summarise(
            gateway=ai.gateway,
            client=client,
            turns=plan.overflow,
            previous=conversation.summary,
            context=AICallContext(
                feature="chat_summary", budget_id=budget_id, conversation_id=conversation_id
            ),
            think=await ai._never_think(client),
            options=await ai._merged_options(client, vision=False),
            timeout=float(await settings.get("ai_chat_timeout_s") or "120"),
        )
    except Exception as exc:
        log.exception("ai: could not summarise a chat on request")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The model could not summarise this chat. Nothing was changed.",
        ) from exc
    _store_summary(conversation, plan, folded)
    return await _detail(repo, conversation, messages)


@router.delete(
    "/{budget_id}/ai/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_conversation(
    budget_id: BudgetAccess,
    conversation_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
) -> None:
    repo = AIChatRepository(session)
    conversation = await repo.get_conversation(conversation_id, budget_id)
    if conversation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such conversation")
    await repo.delete_conversation(conversation)


@router.get("/{budget_id}/ai/calls", response_model=AICallListResponse)
async def list_calls(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    feature: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AICallListResponse:
    repo = AIChatRepository(session)
    rows, total = await repo.list_calls(budget_id, feature=feature, limit=limit, offset=offset)
    return AICallListResponse(
        calls=[
            AICallResponse(
                id=c.id,
                feature=c.feature,
                feature_label=FEATURES.get(c.feature, c.feature),
                model=c.model,
                endpoint=c.endpoint,
                status=c.status,
                error=c.error,
                round=c.round,
                duration_ms=c.duration_ms,
                prompt_tokens=c.prompt_tokens,
                completion_tokens=c.completion_tokens,
                tool_call_count=c.tool_call_count,
                created_at=c.created_at,
            )
            for c in rows
        ],
        total_count=total,
    )


# Registered BEFORE /calls/{call_id}: FastAPI matches in declaration order, and
# the parameterised route would otherwise swallow "payloads" and fail to parse
# it as a UUID.
@router.delete("/{budget_id}/ai/calls/payloads", status_code=status.HTTP_200_OK)
async def purge_payloads(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
) -> dict:
    """Drop every stored prompt and response, keeping the call list."""
    repo = AIChatRepository(session)
    removed = await repo.delete_payloads(budget_id)
    return {"removed": removed}


@router.get("/{budget_id}/ai/calls/{call_id}", response_model=AICallDetailResponse)
async def get_call(
    budget_id: BudgetAccess,
    call_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
) -> AICallDetailResponse:
    repo = AIChatRepository(session)
    call = await repo.get_call(call_id, budget_id)
    if call is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such call")
    payload = call.payload
    request = (payload.request if payload else {}) or {}
    return AICallDetailResponse(
        id=call.id,
        feature=call.feature,
        feature_label=FEATURES.get(call.feature, call.feature),
        model=call.model,
        endpoint=call.endpoint,
        status=call.status,
        error=call.error,
        round=call.round,
        duration_ms=call.duration_ms,
        prompt_tokens=call.prompt_tokens,
        completion_tokens=call.completion_tokens,
        tool_call_count=call.tool_call_count,
        created_at=call.created_at,
        system=request.get("system"),
        messages=request.get("messages") or [],
        tools=request.get("tools") or [],
        response=payload.response if payload else None,
        thinking=payload.thinking if payload else None,
        tool_trace=(payload.tool_trace if payload else None) or [],
        # Retention drops the heavy half and keeps the light one, so "no
        # payload" means aged out rather than never recorded.
        payload_pruned=payload is None,
    )
