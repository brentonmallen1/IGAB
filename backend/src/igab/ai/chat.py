"""The chat turn: ask the model, run what it asks for, ask again, answer.

Emits typed events rather than a token stream of prose. LoreStudio, which this
borrows from, marks a model's reasoning with `<|channel>thought` sentinels
inside the text and has the browser regex them back out; that cannot carry tool
state, breaks if a model ever emits the literal text, and duplicates the parse
between streaming and final render. Typed events cost nothing and carry
everything.

The loop is bounded three ways — turns, total tool calls, and a wall clock —
because a small local model will happily call the same tool forever. At the
bound it gets one more turn with the tools removed, so it must answer in prose:
a stream that simply stops reads to the user as a crash.
"""

import asyncio
import time
from collections.abc import AsyncIterator, Sequence
from contextlib import aclosing
from dataclasses import dataclass, field
from typing import Any

from igab.ai import actions as action_rules
from igab.ai import memory as memory_rules
from igab.ai.context import (
    STATUS_CANCELLED,
    STATUS_ERROR,
    STATUS_OK,
    AICallContext,
    AICallResult,
    ToolInvocation,
)
from igab.ai.gateway import AIGateway, absorb_meta
from igab.ai.grounding import GroundingReport
from igab.ai.grounding import check as check_grounding
from igab.ai.tools import executor
from igab.ai.tools.context import ToolContext
from igab.ai.tools.registry import ollama_schema
from igab.integrations.ollama.client import OllamaClient


@dataclass
class ChatEvent:
    """One thing worth telling the browser about."""

    type: str
    data: dict[str, Any] = field(default_factory=dict)


@dataclass
class ChatOutcome:
    """What the turn produced, for persisting once it is over."""

    content: str = ""
    thinking: str | None = None
    #: How long the model spent reasoning, across every round. Timed here so
    #: the live answer and the stored one show the same figure.
    thinking_ms: int = 0
    tool_invocations: list[ToolInvocation] = field(default_factory=list)
    call_results: list[AICallResult] = field(default_factory=list)
    error: str | None = None
    #: Whether the figures in the answer trace back to what was looked up.
    grounding: GroundingReport | None = None
    #: Changes proposed during the turn, as served, in order. The caller ties
    #: them to the answer once it has an id.
    actions: list[dict] = field(default_factory=list)
    #: Things kept during the turn, as served, in order. Tied to the answer
    #: the same way.
    memories: list[dict] = field(default_factory=list)


async def run_turn(
    *,
    gateway: AIGateway,
    client: OllamaClient,
    tool_ctx: ToolContext,
    messages: list[dict],
    context: AICallContext,
    use_tools: bool,
    think: bool | None = None,
    options: dict | None = None,
    timeout: float = 120.0,
    outcome: ChatOutcome,
    given: Sequence[Any] = (),
    actions: Sequence[str] = (),
    memory: bool = False,
    web: bool = False,
) -> AsyncIterator[ChatEvent]:
    """Drive one user message to an answer, yielding events as it goes.

    `outcome` is filled in as the turn runs so the caller can persist the
    result even when the stream is cut short.

    `given` is budget data the caller put in the prompt itself — the snapshot.
    The answer may quote it, so its figures are checked against it exactly as
    they are against a lookup's result.

    `actions` names the change tools this turn is given on top of the
    lookups: the ones the household allows, decided by the caller. `memory`
    says whether it is given the tools that keep and search what it was told,
    `web` whether it is given the one that reads a link the person pasted.
    """
    working = list(messages)
    seen: dict[str, Any] = {}
    started = time.monotonic()
    tools = ollama_schema(actions, memory=memory, web=web) if use_tools else None
    nudged = False

    for turn in range(executor.MAX_TURNS):
        last_turn = turn == executor.MAX_TURNS - 1
        over_budget = (
            len(outcome.tool_invocations) >= executor.MAX_TOOL_CALLS
            or (time.monotonic() - started) > timeout
        )
        # The final turn drops the tools, so the model has no choice but to
        # answer. Stopping instead would end the stream with no assistant text.
        turn_tools = None if (last_turn or over_budget) else tools

        result = AICallResult(
            context=_round_context(context, turn),
            model=client.model,
            host=client.host,
            endpoint="chat",
            # Lifted out of the message list as well as left in it: the
            # transparency view has a section for the system prompt, and it
            # reads this field rather than digging through the transcript.
            system=next(
                (m.get("content") for m in working if m.get("role") == "system"),
                None,
            ),
            messages=list(working),
            options=dict(options or {}),
            tools=turn_tools or [],
            thinking_enabled=bool(think),
        )
        gateway.last_result = result
        call_started = time.monotonic()
        heard = _Round()
        try:
            async for event in _listen(
                client,
                working,
                heard,
                outcome,
                tools=turn_tools,
                think=think,
                options=options,
                timeout=timeout,
            ):
                yield event
        except asyncio.CancelledError:
            # The user closed the panel. Record it as what it is and let the
            # cancellation continue — swallowing it would both fabricate an
            # error and stop the request unwinding.
            result.status = STATUS_CANCELLED
            result.error = "cancelled"
            result.duration_ms = int((time.monotonic() - call_started) * 1000)
            outcome.call_results.append(result)
            raise
        except Exception as exc:
            result.status = STATUS_ERROR
            result.error = f"{type(exc).__name__}: {exc}"[:2000]
            result.duration_ms = int((time.monotonic() - call_started) * 1000)
            outcome.call_results.append(result)
            outcome.error = result.error
            yield ChatEvent("error", {"message": _friendly(exc)})
            return

        message = heard.message
        result.duration_ms = int((time.monotonic() - call_started) * 1000)
        text = _absorb(result, message, client)

        if result.thinking:
            # Every round's reasoning, in order: the panel was shown all of it
            # as it streamed, and a stored message that kept only the last
            # round would reopen showing less than was seen.
            outcome.thinking = "\n\n".join(filter(None, [outcome.thinking, result.thinking]))

        tool_calls = message.get("tool_calls") or []
        if not tool_calls:
            outcome.call_results.append(result)
            unbacked = _unbacked(text, outcome, working, remembers=memory)
            if unbacked and not nudged and not last_turn:
                # It said it proposed a change, or noted something, and
                # called nothing. Once, it is told so: to actually do it
                # where it can, and to take the claim back where it cannot.
                nudged = True
                yield _nudge(working, text, unbacked, can_propose=bool(actions and turn_tools))
                continue
            for event in _finish(outcome, text, given, unbacked, result):
                yield event
            return

        if heard.streamed_prose:
            # Prose a model wrote on its way to a tool call is not the answer,
            # and it was already shown as one. Take it back before the lookup
            # runs, or the real answer would be appended to it.
            yield ChatEvent("retract", {})

        # The model asked for something. Keep its turn in the history exactly
        # as it came back, or the next round loses what it was doing.
        working.append({"role": "assistant", "content": text, "tool_calls": tool_calls})
        async for event in _run_tools(
            tool_calls, tool_ctx, seen, working, outcome, result, started + timeout
        ):
            yield event

    # Every turn used and the model never stopped asking for tools.
    outcome.content = outcome.content or _out_of_rounds(outcome)
    yield ChatEvent("token", {"delta": outcome.content})
    yield _grounding_event(outcome, outcome.content, given, None)


@dataclass
class _Round:
    """What one streamed round trip left behind once it was over."""

    #: The whole assistant message, with any tool calls.
    message: dict = field(default_factory=dict)
    #: Whether any prose was shown to the user as it arrived.
    streamed_prose: bool = False


async def _listen(
    client: OllamaClient,
    working: list[dict],
    heard: _Round,
    outcome: ChatOutcome,
    *,
    tools: list[dict] | None,
    think: bool | None,
    options: dict | None,
    timeout: float,
) -> AsyncIterator[ChatEvent]:
    """One round trip to the model, passed on as it arrives.

    Reasoning and prose become events the moment they are received; the whole
    message lands on ``heard`` at the end. ``aclosing`` matters: when the user
    closes the panel this generator is closed mid-read, and the connection to
    Ollama has to close with it or the model keeps generating for nobody.
    """
    thinking_since: float | None = None
    # The client's own timeout bounds the wait for the next piece, so a model
    # stuck repeating itself — always sending, never finishing — passed it
    # every time and ran until someone closed the panel. This bounds the
    # round. Leaving the block closes the connection, which stops the model.
    deadline = time.monotonic() + timeout
    async with aclosing(
        client.chat_stream(working, tools=tools, think=think, options=options, timeout=timeout)
    ) as pieces:
        async for kind, value in pieces:
            if time.monotonic() > deadline:
                raise RoundTooLong(timeout)
            if kind == "thinking":
                if thinking_since is None:
                    thinking_since = time.monotonic()
                yield ChatEvent("thinking", {"delta": value})
            elif kind == "content":
                if thinking_since is not None:
                    yield _thought(outcome, thinking_since)
                    thinking_since = None
                heard.streamed_prose = True
                yield ChatEvent("token", {"delta": value})
            else:
                heard.message = value
    if thinking_since is not None:
        # Thought, then went straight to a tool with no prose in between.
        yield _thought(outcome, thinking_since)


class RoundTooLong(Exception):
    """One round trip kept producing output past the time it was allowed."""


def _thought(outcome: ChatOutcome, since: float) -> ChatEvent:
    """Close one stretch of reasoning and report the running total."""
    outcome.thinking_ms += int((time.monotonic() - since) * 1000)
    return ChatEvent("thought", {"ms": outcome.thinking_ms})


def _round_context(context: AICallContext, turn: int) -> AICallContext:
    """The same call context, stamped with which round trip this is.

    A tool loop writes one row per round sharing a message id; the round is
    what makes the sequence readable in the activity log.
    """
    return AICallContext(
        feature=context.feature,
        budget_id=context.budget_id,
        conversation_id=context.conversation_id,
        message_id=context.message_id,
        round=turn,
    )


def _out_of_rounds(outcome: ChatOutcome) -> str:
    """What stands in for an answer the model never got round to writing.

    Different when it spent its rounds proposing changes: those are on the
    screen with buttons under this line, and "I could not settle on an
    answer" beside them reads as though they should not be trusted.
    """
    if outcome.actions:
        return (
            "I've put what I'd change below. Nothing has happened yet: each one "
            "waits for you to confirm or cancel it."
            if any(a.get("status") == action_rules.PENDING for a in outcome.actions)
            else "The changes below are what I did."
        )
    return (
        "I looked several things up but could not settle on an answer. "
        "Try asking about one month or one envelope at a time."
    )


async def _run_tools(
    tool_calls: list[dict],
    tool_ctx: ToolContext,
    seen: dict[str, Any],
    working: list[dict],
    outcome: ChatOutcome,
    result: AICallResult,
    deadline: float,
) -> AsyncIterator[ChatEvent]:
    """Run the calls one round asked for, until the turn's allowance is spent."""
    for raw in tool_calls:
        if _out_of_budget(outcome, deadline, working):
            break
        async for event in _dispatch(raw, tool_ctx, seen, working, outcome, result):
            yield event
    outcome.call_results.append(result)


def _nudge(working: list[dict], text: str, unbacked: str, *, can_propose: bool) -> ChatEvent:
    """Tell the model it did not do what it said, and take back what it said.

    Returns the event that clears the claim from the panel; the answer that
    follows the nudge is the one that stands.
    """
    told = memory_rules.NUDGE if unbacked == "memory" else action_rules.nudge(can_propose)
    working += [{"role": "assistant", "content": text}, {"role": "user", "content": told}]
    return ChatEvent("retract", {})


def _finish(
    outcome: ChatOutcome,
    text: str,
    given: Sequence[Any],
    unbacked: str | None,
    result: AICallResult,
) -> list[ChatEvent]:
    """Close the turn on the model's answer: check it, then say what it cost."""
    outcome.content = text
    return [
        _grounding_event(outcome, text, given, unbacked),
        ChatEvent(
            "usage",
            {"prompt_tokens": result.prompt_tokens, "eval_tokens": result.completion_tokens},
        ),
    ]


def _unbacked(
    answer: str, outcome: ChatOutcome, working: list[dict], *, remembers: bool
) -> str | None:
    """What the answer claims to have done that this turn did not do:
    ``"change"``, ``"memory"``, or None.

    A change: not when it proposed one this turn, and not when an earlier
    answer in the conversation did — "I proposed that a moment ago and it is
    still waiting" is then true, and the reminders in the history are how it
    knows. A memory: only where there is a memory to keep things in; with it
    switched off, "noted" is a figure of speech and nothing is promised.
    """
    if not outcome.actions and action_rules.claims_change(answer):
        earlier = any(
            m.get("role") == "assistant" and "[You proposed to " in str(m.get("content") or "")
            for m in working
        )
        if not earlier:
            return "change"
    if remembers and not outcome.memories and memory_rules.claims_kept(answer):
        return "memory"
    return None


def _grounding_event(
    outcome: ChatOutcome, answer: str, given: Sequence[Any], unbacked: str | None
) -> ChatEvent:
    """Check the answer against what it had to go on, and say so.

    The prompt asks the model not to invent a figure; this is the part that
    checks whether it did. Recorded on the outcome as well as streamed, so the
    verdict is stored with the message rather than only seen once.

    What it had to go on is every lookup's result plus whatever it was `given`
    up front. Each of those counts as a source: an answer that quotes Ready to
    Assign from the snapshot has not "given figures without looking anything
    up", which is what a count of zero is shown as.
    """
    outcome.grounding = check_grounding(
        answer, [*given, *(t.result for t in outcome.tool_invocations)]
    )
    outcome.grounding.unbacked_change = unbacked == "change"
    outcome.grounding.unbacked_memory = unbacked == "memory"
    return ChatEvent("grounding", outcome.grounding.as_record())


def _absorb(result: AICallResult, message: dict, client: OllamaClient) -> str:
    """Copy what came back onto the record, and return the prose.

    Thinking, the stop reason and token counts arrive on the client's
    `last_meta` rather than in the message body; the gateway's reader takes
    them, for chat rounds and generate calls alike.
    """
    text = (message.get("content") or "").strip()
    result.response = text
    absorb_meta(result, client)
    result.status = STATUS_OK
    return text


def _out_of_budget(outcome: ChatOutcome, deadline: float, working: list[dict]) -> bool:
    """Whether this turn has spent its allowance of lookups or its clock.

    Checked before every call rather than between turns: a model can ask for a
    dozen tools in one message, and reading the cap only between turns let all
    of them run — `guide_checkup`, which fans out across the whole budget,
    included.

    Says so in the transcript rather than going quiet, so the model answers
    with what it has instead of waiting for a result that is not coming.
    """
    if len(outcome.tool_invocations) >= executor.MAX_TOOL_CALLS:
        working.append(
            {
                "role": "tool",
                "content": (
                    '{"error": "No more lookups are allowed for this question. '
                    'Answer with what you already have."}'
                ),
                "tool_name": "budget",
            }
        )
        return True
    return time.monotonic() > deadline


async def _dispatch(
    raw: dict,
    tool_ctx: ToolContext,
    seen: dict[str, Any],
    working: list[dict],
    outcome: ChatOutcome,
    result: AICallResult,
) -> AsyncIterator[ChatEvent]:
    """Run one tool call the model asked for, and say so twice.

    Once before, so the panel can show what it reached for while it runs, and
    once after with what came back — including the arguments as the model wrote
    them beside the ones that actually ran. The difference between those two is
    where a small model's mistake is visible.
    """
    function = raw.get("function") or {}
    name = str(function.get("name") or "")
    arguments = function.get("arguments")
    if not isinstance(arguments, dict):
        arguments = {}

    yield ChatEvent("tool_call", {"name": name, "arguments": arguments})

    key = executor.dedupe_key(name, arguments)
    if key in seen:
        # The cheapest loop a small model falls into. Answer from cache and say
        # so, rather than pretending it did not ask.
        invocation = ToolInvocation(
            name=name,
            arguments=arguments,
            resolved_arguments=arguments,
            result={**seen[key], "note": "You already asked this. Here is the same answer."},
        )
    else:
        invocation = await executor.run(tool_ctx, name, arguments)
        if invocation.error is None and isinstance(invocation.result, dict):
            seen[key] = invocation.result
            # A proposal made, or something kept. Only on the call that did
            # it: a repeat answered from the cache above is the same one, not
            # a second card.
            for kind, made in (("action", outcome.actions), ("memory", outcome.memories)):
                item = invocation.result.get(kind)
                if isinstance(item, dict) and item.get("id"):
                    # Brought up to date in the same answer, it is still one
                    # thing: the later word replaces the earlier in place.
                    made[:] = [m for m in made if m.get("id") != item["id"]] + [item]
                    yield ChatEvent(kind, item)

    outcome.tool_invocations.append(invocation)
    result.tool_invocations.append(invocation)
    working.append({"role": "tool", "content": _as_text(invocation.result), "tool_name": name})
    yield ChatEvent(
        "tool_result",
        {
            "name": name,
            "arguments": invocation.arguments,
            "resolved_arguments": invocation.resolved_arguments,
            "delegates_to": invocation.delegates_to,
            "rows": invocation.row_count,
            "truncated": invocation.truncated,
            "duration_ms": invocation.duration_ms,
            "error": invocation.error,
        },
    )


def _as_text(result: Any) -> str:
    import json

    try:
        return json.dumps(result, default=str)
    except (TypeError, ValueError):
        return str(result)


def _friendly(exc: BaseException) -> str:
    """What the user reads when a call fails.

    The class name, not the repr: a connection error's repr carries the host
    and port, which belongs in the log rather than in a chat bubble.
    """
    import httpx

    if isinstance(exc, httpx.TimeoutException):
        return "The model took too long to answer. It may be loading — try again."
    if isinstance(exc, RoundTooLong):
        return (
            "The model kept going without finishing, so it was stopped. "
            "Try asking again, or about one thing at a time."
        )
    if isinstance(exc, httpx.ConnectError):
        return "Could not reach Ollama. Check the AI settings."
    return "Something went wrong talking to the model."
