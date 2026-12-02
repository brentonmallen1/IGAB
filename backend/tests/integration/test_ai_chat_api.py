"""The chat endpoints, including the two traps that make streaming here hard.

The important assertions are not "a model answered". They are:

- the master switch is actually enforced, which it was not for any AI route;
- a conversation id from another budget does not resolve;
- the assistant turn is persisted after the stream ends — the `CommitRoute`
  trap, where a StreamingResponse returns before its body has produced anything
  and the request's transaction is committed empty.
"""

import json
import uuid
from datetime import date

from sqlalchemy import select

from igab.ai.tools import handlers
from igab.ai.tools.context import build_tool_context
from igab.db.models import AICall, AIConversation, AIMessage

from .factories import (
    add_budget_member,
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_transaction,
    create_user,
)
from .test_budget_membership import as_user


async def _enable_ai(api_client) -> None:
    await api_client.put("/api/v1/settings/ai_enabled", json={"value": "true"})


async def _budget(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    await db_session.flush()
    return budget


def _events(body: str) -> list[tuple[str, dict]]:
    """Parse an SSE body into (event, data) pairs."""
    out = []
    for block in body.strip().split("\n\n"):
        if not block.strip():
            continue
        name, payload = None, None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: ") :]
            elif line.startswith("data: "):
                payload = json.loads(line[len("data: ") :])
        if name is not None:
            out.append((name, payload or {}))
    return out


class TestTheMasterSwitchIsEnforced:
    async def test_chat_refuses_when_ai_is_off(self, api_client, db_session):
        """`ai_enabled` was read in one function and enforced by no endpoint,
        so every AI route ran with AI switched off."""
        budget = await _budget(api_client, db_session)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hello"})
        assert response.status_code == 403
        assert "switched off" in response.json()["detail"]

    async def test_no_conversation_is_created_when_refused(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hello"})
        rows = (await db_session.execute(select(AIConversation))).scalars().all()
        assert rows == []


class TestRequestValidation:
    async def test_an_empty_message_is_rejected(self, api_client, db_session):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": ""})
        assert response.status_code == 422

    async def test_an_unknown_page_context_kind_is_rejected(self, api_client, db_session):
        """The union is discriminated, so a page nobody declared is a 422
        rather than a blob silently ignored."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={"message": "hi", "page_context": {"kind": "spaceship"}},
        )
        assert response.status_code == 422

    async def test_a_known_page_context_is_accepted(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={
                "message": "hi",
                "page_context": {"kind": "budget", "month": "2026-09-01"},
            },
        )
        assert response.status_code == 200


def _fake_model(monkeypatch, replies: list[dict]) -> list[str]:
    """Replace the transport, keeping every layer above it real. Returns the
    list the fake appends each call's model name to."""
    from igab.integrations.ollama.client import OllamaClient

    queue = list(replies)
    used: list[str] = []

    async def fake_chat_stream(self, messages, **kwargs):
        reply = queue.pop(0) if queue else {"message": {"content": "done"}}
        message = reply["message"]
        if message.get("thinking"):
            yield "thinking", message["thinking"]
        if message.get("content"):
            yield "content", message["content"]
        self.last_meta = {"prompt_eval_count": 12, "eval_count": 4}
        if message.get("thinking"):
            self.last_meta["thinking"] = message["thinking"]
        used.append(self.model)
        yield "message", {k: v for k, v in message.items() if k != "thinking"}

    async def fake_caps(self, model=None):
        return ["completion"]  # no "tools"

    monkeypatch.setattr(OllamaClient, "chat_stream", fake_chat_stream)
    monkeypatch.setattr(OllamaClient, "capabilities", fake_caps)
    return used


class TestTheStreamAndWhatItLeavesBehind:
    async def test_the_answer_streams_as_typed_events(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "Two shops posted late."}}])

        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "why is Groceries over?"}
        )
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        events = _events(response.text)
        kinds = [name for name, _ in events]
        assert kinds[0] == "start"
        assert "token" in kinds
        assert kinds[-1] == "done"

    async def test_a_model_without_tools_says_so(self, api_client, db_session, monkeypatch):
        """It still answers, degraded, rather than pretending to have looked
        something up."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "I cannot look that up."}}])
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        start = next(data for name, data in _events(response.text) if name == "start")
        assert start["tools"] is False

    async def test_the_user_message_is_persisted(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "a question"})
        rows = (await db_session.execute(select(AIMessage))).scalars().all()
        assert any(m.role == "user" and m.content == "a question" for m in rows)

    async def test_a_conversation_is_titled_from_the_first_message(
        self, api_client, db_session, monkeypatch
    ):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "why is Groceries overspent?"}
        )
        conversation = (await db_session.execute(select(AIConversation))).scalars().one()
        assert conversation.title == "why is Groceries overspent?"


class TestConversationScoping:
    async def test_another_budgets_conversation_is_not_found(
        self, api_client, db_session, monkeypatch
    ):
        """A conversation id alone must not reach across budgets."""
        await _enable_ai(api_client)
        mine = await _budget(api_client, db_session)
        other_user = await create_user(db_session)
        theirs = await create_budget(db_session, other_user)
        await db_session.flush()

        from igab.repositories.ai_chat_repo import AIChatRepository

        conversation = await AIChatRepository(db_session).create_conversation(
            theirs.id, other_user.id, "theirs"
        )
        await db_session.flush()

        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        response = await api_client.post(
            f"/api/v1/{mine.id}/ai/chat",
            json={"message": "hi", "conversation_id": str(conversation.id)},
        )
        assert response.status_code == 404

    async def test_listing_and_fetching_a_conversation(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        from igab.repositories.ai_chat_repo import AIChatRepository

        repo = AIChatRepository(db_session)
        conversation = await repo.create_conversation(budget.id, api_client.test_user.id, "Hello")
        await repo.add_message(conversation.id, role="user", content="a question")
        await db_session.flush()

        listing = await api_client.get(f"/api/v1/{budget.id}/ai/conversations")
        assert listing.status_code == 200
        assert listing.json()[0]["title"] == "Hello"
        assert listing.json()[0]["message_count"] == 1

        detail = await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{conversation.id}")
        assert detail.status_code == 200
        assert detail.json()["messages"][0]["content"] == "a question"

    async def test_deleting_a_conversation(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        from igab.repositories.ai_chat_repo import AIChatRepository

        conversation = await AIChatRepository(db_session).create_conversation(
            budget.id, api_client.test_user.id, "Bye"
        )
        await db_session.flush()
        response = await api_client.delete(
            f"/api/v1/{budget.id}/ai/conversations/{conversation.id}"
        )
        assert response.status_code == 204

    async def test_a_missing_conversation_is_404(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        response = await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{uuid.uuid4()}")
        assert response.status_code == 404


class TestTheCallLogEndpoints:
    async def _a_call(self, db_session, budget, **overrides):
        call = AICall(
            budget_id=budget.id,
            feature=overrides.pop("feature", "chat"),
            model="gemma4:31b",
            host="http://localhost:11434",
            endpoint="chat",
            status="ok",
            round=0,
            **overrides,
        )
        db_session.add(call)
        await db_session.flush()
        return call

    async def test_listing_calls(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        await self._a_call(db_session, budget)
        response = await api_client.get(f"/api/v1/{budget.id}/ai/calls")
        assert response.status_code == 200
        body = response.json()
        assert body["total_count"] == 1
        assert body["calls"][0]["feature_label"].startswith("Answering")

    async def test_installation_calls_are_listed_too(self, api_client, db_session):
        """A probe with no budget still happened on this install, and hiding
        it would make "Ollama is unreachable" invisible."""
        budget = await _budget(api_client, db_session)
        db_session.add(
            AICall(
                budget_id=None,
                feature="receipt_gate",
                model="m",
                host="h",
                endpoint="generate",
                status="error",
                error="TimeoutError",
                round=0,
            )
        )
        await db_session.flush()
        response = await api_client.get(f"/api/v1/{budget.id}/ai/calls")
        assert response.json()["total_count"] == 1

    async def test_call_detail_reports_a_pruned_payload_honestly(self, api_client, db_session):
        """Retention drops the heavy half, so "no payload" means aged out —
        not that the call was never recorded."""
        budget = await _budget(api_client, db_session)
        call = await self._a_call(db_session, budget)
        response = await api_client.get(f"/api/v1/{budget.id}/ai/calls/{call.id}")
        assert response.status_code == 200
        assert response.json()["payload_pruned"] is True

    async def test_purging_payloads_keeps_the_calls(self, api_client, db_session):
        from igab.db.models import AICallPayload

        budget = await _budget(api_client, db_session)
        call = await self._a_call(db_session, budget)
        db_session.add(AICallPayload(ai_call_id=call.id, request={}, response="secret"))
        await db_session.flush()

        response = await api_client.delete(f"/api/v1/{budget.id}/ai/calls/payloads")
        assert response.status_code == 200
        assert response.json()["removed"] == 1
        remaining = (await db_session.execute(select(AICall))).scalars().all()
        assert len(remaining) == 1

    async def test_payloads_is_not_parsed_as_a_call_id(self, api_client, db_session):
        """The literal route must be declared before /calls/{call_id}."""
        budget = await _budget(api_client, db_session)
        response = await api_client.delete(f"/api/v1/{budget.id}/ai/calls/payloads")
        assert response.status_code == 200

    async def test_a_missing_call_is_404(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        response = await api_client.get(f"/api/v1/{budget.id}/ai/calls/{uuid.uuid4()}")
        assert response.status_code == 404


class TestTheStreamsOwnSession:
    """The CommitRoute trap, pinned.

    `CommitRoute` commits inside the handler, before the response is sent, and
    a StreamingResponse returns the moment it is constructed. So the request's
    transaction is committed empty and its connection wanted back in a pool of
    five, while the generator has produced nothing yet. Anything the stream
    writes through the request session would land after the whole answer was
    sent — the exact staleness `api/route.py` is an essay about.

    These patch `AsyncSessionLocal` to hand back the test session, which is
    what the generator reaches for, so the writes are visible to assertions.
    """

    @staticmethod
    def _own_session(monkeypatch, db_session, *, quiet_log: bool = True):
        """Point the generator's session factory at the test session.

        Production opens two independent sessions here — one for the assistant
        turn, one per call-log row — and they never contend. Handing both the
        *same* session, as this must to make the writes visible to assertions,
        puts two operations on one asyncpg connection at once. So the call log
        is silenced by default; it is asserted at its own boundary below and
        against a real database in test_ai_call_log_writes.py.
        """
        from contextlib import asynccontextmanager

        import igab.db.session as session_module
        from igab.ai import call_log

        @asynccontextmanager
        async def factory():
            yield db_session

        monkeypatch.setattr(session_module, "AsyncSessionLocal", factory)
        if quiet_log:
            monkeypatch.setattr(call_log, "submit", lambda result: None)

    async def test_the_assistant_turn_lands_after_the_stream_ends(
        self, api_client, db_session, monkeypatch
    ):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "Two shops posted late."}}])
        self._own_session(monkeypatch, db_session)

        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "why?"})
        assert response.status_code == 200

        rows = (await db_session.execute(select(AIMessage))).scalars().all()
        assistant = [m for m in rows if m.role == "assistant"]
        assert len(assistant) == 1
        assert assistant[0].content == "Two shops posted late."

    async def test_the_done_event_names_the_persisted_message(
        self, api_client, db_session, monkeypatch
    ):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        self._own_session(monkeypatch, db_session)

        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        done = next(data for name, data in _events(response.text) if name == "done")
        assert done["message_id"] is not None

    async def test_the_model_call_is_submitted_to_the_log(
        self, api_client, db_session, monkeypatch
    ):
        """Every round trip is handed to the recorder.

        Asserted at the submit boundary rather than in the database, because
        production writes it from a session of its own — sharing one here would
        put the write inside another session's flush. That the row then lands
        is `test_ai_call_log_writes.py`.
        """
        from igab.ai import call_log

        submitted = []
        monkeypatch.setattr(call_log, "submit", submitted.append)

        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "ok"}}])
        # This test owns the submit patch, so the helper must not replace it.
        self._own_session(monkeypatch, db_session, quiet_log=False)

        await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})

        assert len(submitted) == 1
        result = submitted[0]
        assert result.context.feature == "chat"
        assert result.context.budget_id == budget.id
        assert result.prompt_tokens == 12
        assert result.status == "ok"


def _installed(monkeypatch, *names: str) -> None:
    from igab.services.ai_service import AIService

    async def fake_list(self):
        return [{"name": n, "size": 1, "capabilities": [], "context_length": None} for n in names]

    monkeypatch.setattr(AIService, "list_models", fake_list)


class TestAModelPerChat:
    async def test_a_chosen_model_is_used_and_kept(self, api_client, db_session, monkeypatch):
        """Picked in the panel, it belongs to that conversation: the next
        message, which does not repeat it, still runs on it."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _installed(monkeypatch, "gemma4:test", "qwen3:test")
        used = _fake_model(monkeypatch, [])

        first = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "hi", "model": "qwen3:test"}
        )
        start = dict(_events(first.text))["start"]
        assert start["model"] == "qwen3:test"
        await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={"message": "again", "conversation_id": start["conversation_id"]},
        )
        assert used == ["qwen3:test", "qwen3:test"]

        detail = await api_client.get(
            f"/api/v1/{budget.id}/ai/conversations/{start['conversation_id']}"
        )
        assert detail.json()["model"] == "qwen3:test"
        listed = await api_client.get(f"/api/v1/{budget.id}/ai/conversations")
        assert listed.json()[0]["model"] == "qwen3:test"

    async def test_a_chat_that_never_chose_follows_the_default(
        self, api_client, db_session, monkeypatch
    ):
        await _enable_ai(api_client)
        await api_client.put("/api/v1/settings/ollama_chat_model", json={"value": "gemma4:test"})
        budget = await _budget(api_client, db_session)
        used = _fake_model(monkeypatch, [])
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        start = dict(_events(response.text))["start"]
        assert used == ["gemma4:test"] and start["model"] == "gemma4:test"
        detail = await api_client.get(
            f"/api/v1/{budget.id}/ai/conversations/{start['conversation_id']}"
        )
        assert detail.json()["model"] is None

    async def test_changing_it_only_moves_that_chat(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        await api_client.put("/api/v1/settings/ollama_chat_model", json={"value": "gemma4:test"})
        budget = await _budget(api_client, db_session)
        _installed(monkeypatch, "gemma4:test", "qwen3:test")
        used = _fake_model(monkeypatch, [])
        await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "one", "model": "qwen3:test"}
        )
        await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "two"})
        assert used == ["qwen3:test", "gemma4:test"]

    async def test_a_model_that_is_not_installed_is_refused(
        self, api_client, db_session, monkeypatch
    ):
        """Stored unchecked, it would fail every later message in the chat."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _installed(monkeypatch, "gemma4:test")
        _fake_model(monkeypatch, [])
        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "hi", "model": "nope:1b"}
        )
        assert response.status_code == 422
        assert "not installed" in response.json()["detail"]
        assert (await db_session.execute(select(AIConversation))).scalars().all() == []


class TestThinkingTime:
    async def test_it_is_streamed_and_stored(self, api_client, db_session, monkeypatch):
        """The live answer and the reopened one show the same figure because
        both come from here."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"thinking": "Hmm.", "content": "Over."}}])
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        events = _events(response.text)
        thought = dict(events)["thought"]["ms"]
        conversation_id = dict(events)["start"]["conversation_id"]
        detail = await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{conversation_id}")
        answer = detail.json()["messages"][-1]
        assert answer["thinking"] == "Hmm."
        # Zero is stored as "no figure": a fake model reasons in no time at all.
        assert answer["thinking_ms"] == (thought or None)

    async def test_an_answer_without_reasoning_has_none(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        _fake_model(monkeypatch, [{"message": {"content": "Over."}}])
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        events = _events(response.text)
        assert "thought" not in dict(events)
        conversation_id = dict(events)["start"]["conversation_id"]
        detail = await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{conversation_id}")
        assert detail.json()["messages"][-1]["thinking_ms"] is None


def _recording_model(monkeypatch, *, summary: str | Exception = "SUMMARY: asked about groceries."):
    """A fake transport that records what the model was sent, for both the
    chat rounds and the summarising call."""
    from igab.integrations.ollama.client import OllamaClient

    seen: dict[str, list] = {"chat": [], "summarise": []}

    async def fake_chat_stream(self, messages, **kwargs):
        seen["chat"].append(list(messages))
        yield "content", "ok"
        self.last_meta = {"prompt_eval_count": 3000, "eval_count": 96}
        yield "message", {"role": "assistant", "content": "ok"}

    async def fake_generate(self, prompt, **kwargs):
        seen["summarise"].append({"prompt": prompt, **kwargs})
        if isinstance(summary, Exception):
            raise summary
        self.last_meta = {"prompt_eval_count": 50, "eval_count": 20}
        return summary

    async def fake_caps(self, model=None):
        return ["completion"]

    monkeypatch.setattr(OllamaClient, "chat_stream", fake_chat_stream)
    monkeypatch.setattr(OllamaClient, "generate", fake_generate)
    monkeypatch.setattr(OllamaClient, "capabilities", fake_caps)
    return seen


#: About 1,200 tokens by the estimate. Two of these do not fit the 1,638
#: tokens of history a 4,096-token window allows; one does.
_LONG = "Groceries question. " + "x" * 3_580


async def _small_window(api_client) -> None:
    await _enable_ai(api_client)
    await api_client.put("/api/v1/settings/ai_chat_num_ctx", json={"value": "4096"})


class TestHistorySizedToTheWindow:
    async def test_a_short_chat_is_sent_whole_and_never_summarised(
        self, api_client, db_session, monkeypatch
    ):
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)

        first = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "one"})
        cid = dict(_events(first.text))["start"]["conversation_id"]
        second = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "two", "conversation_id": cid}
        )
        assert "summarising" not in dict(_events(second.text))
        assert seen["summarise"] == []
        said = [m["content"] for m in seen["chat"][-1] if m["role"] != "system"]
        assert said == ["one", "ok", "two"]

    async def test_more_than_twenty_short_messages_are_all_sent(
        self, api_client, db_session, monkeypatch
    ):
        """The old rule was a count. Twenty one-liners used a sliver of the
        window and the twenty-first pushed the first out anyway."""
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        cid = None
        for i in range(12):
            body = {"message": f"q{i}"} | ({"conversation_id": cid} if cid else {})
            response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json=body)
            cid = dict(_events(response.text))["start"]["conversation_id"]
        said = [m["content"] for m in seen["chat"][-1] if m["role"] != "system"]
        assert len(said) == 23 and said[0] == "q0"

    async def test_what_no_longer_fits_is_summarised_and_the_rest_sent(
        self, api_client, db_session, monkeypatch
    ):
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)

        first = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": _LONG})
        cid = dict(_events(first.text))["start"]["conversation_id"]
        second = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={"message": _LONG + " again", "conversation_id": cid},
        )
        names = [name for name, _ in _events(second.text)]
        # Announced before it runs, and before the answer.
        assert names.index("summarising") < names.index("summarised") < names.index("token")
        assert dict(_events(second.text))["summarised"] == {"ok": True}

        # One quick call: never thinking, capped, and given the old message.
        (call,) = seen["summarise"]
        assert call["think"] is None  # this fake model does not advertise thinking
        assert call["options"]["num_predict"] == 500 and call["options"]["temperature"] == 0
        assert "Groceries question." in call["prompt"]

        # The model got the summary in place of the first message.
        sent = seen["chat"][-1]
        assert [m["role"] for m in sent] == ["system", "system", "assistant", "user"]
        assert "SUMMARY: asked about groceries." in sent[1]["content"]
        assert sent[-1]["content"].endswith(" again")

        # Stored, pointing at the message it covers; nothing was deleted.
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        assert detail["summarised_through_message_id"] == detail["messages"][0]["id"]
        assert len(detail["messages"]) == 4

    async def test_a_summarised_span_is_not_summarised_again(
        self, api_client, db_session, monkeypatch
    ):
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        first = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": _LONG})
        cid = dict(_events(first.text))["start"]["conversation_id"]
        for text in (_LONG, "short follow-up"):
            await api_client.post(
                f"/api/v1/{budget.id}/ai/chat", json={"message": text, "conversation_id": cid}
            )
        assert len(seen["summarise"]) == 1
        assert "SUMMARY" in seen["chat"][-1][1]["content"]

    async def test_a_later_summary_folds_the_earlier_one_in(
        self, api_client, db_session, monkeypatch
    ):
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        cid = None
        for _ in range(3):
            body = {"message": _LONG} | ({"conversation_id": cid} if cid else {})
            response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json=body)
            cid = dict(_events(response.text))["start"]["conversation_id"]
        assert len(seen["summarise"]) == 2
        assert "SUMMARY: asked about groceries." in seen["summarise"][1]["prompt"]

    async def test_a_failed_summary_does_not_fail_the_turn(
        self, api_client, db_session, monkeypatch
    ):
        """The answer still comes; the old messages are simply not sent this
        time, and nothing is stored, so the next message tries again."""
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch, summary=RuntimeError("model fell over"))
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        first = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": _LONG})
        cid = dict(_events(first.text))["start"]["conversation_id"]
        second = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": _LONG, "conversation_id": cid}
        )
        events = dict(_events(second.text))
        assert events["summarised"] == {"ok": False}
        assert "error" not in events and events["done"]["message_id"] is not None
        assert [m["role"] for m in seen["chat"][-1]] == ["system", "assistant", "user"]
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        assert detail["summarised_through_message_id"] is None


class TestHowFullTheChatIs:
    async def test_it_is_streamed_with_its_window_and_stored(
        self, api_client, db_session, monkeypatch
    ):
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json={"message": "hi"})
        events = dict(_events(response.text))
        # Everything it was sent plus what it wrote, over the window it ran in.
        reading = {"fill": 3096 / 4096, "nearly_full": False}
        assert events["usage"] == {"prompt_tokens": 3000, "eval_tokens": 96, **reading}
        cid = events["start"]["conversation_id"]

        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        assert {k: detail[k] for k in reading} == reading
        listed = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations")).json()[0]
        assert {k: listed[k] for k in reading} == reading

    async def test_a_chat_measured_nearly_full_says_so_and_is_summarised_next_turn(
        self, api_client, db_session, monkeypatch
    ):
        """The notice says older messages are summarised automatically. Two
        one-word exchanges are nowhere near the estimate's limit; the model's
        own count is what fills this chat, and the promise has to hold."""
        await _small_window(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        ask = lambda body: api_client.post(f"/api/v1/{budget.id}/ai/chat", json=body)  # noqa: E731
        cid = dict(_events((await ask({"message": "one"})).text))["start"]["conversation_id"]
        await ask({"message": "two", "conversation_id": cid})
        assert seen["summarise"] == []

        conversation = await db_session.get(AIConversation, uuid.UUID(cid))
        conversation.context_tokens = 3900  # of 4096: lookups, not prose
        await db_session.flush()
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        assert detail["nearly_full"] is True

        events = _events((await ask({"message": "three", "conversation_id": cid})).text)
        assert ("summarised", {"ok": True}) in events
        assert "one" in seen["summarise"][0]["prompt"]
        sent = [m["content"] for m in seen["chat"][-1][1:]]
        assert "SUMMARY" in sent[0] and sent[1:] == ["ok", "three"]

    async def test_a_chat_with_no_answer_yet_is_unmeasured(self, api_client, db_session):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        conversation = AIConversation(budget_id=budget.id, title="empty")
        db_session.add(conversation)
        await db_session.flush()
        detail = (
            await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{conversation.id}")
        ).json()
        assert detail["fill"] is None and detail["nearly_full"] is False


class TestSummariseNow:
    async def _chat(self, api_client, db_session, monkeypatch, messages: int, **model):
        await _enable_ai(api_client)
        budget = await _budget(api_client, db_session)
        seen = _recording_model(monkeypatch, **model)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        cid = None
        for i in range(messages):
            body = {"message": f"question {i}"} | ({"conversation_id": cid} if cid else {})
            response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json=body)
            cid = dict(_events(response.text))["start"]["conversation_id"]
        return budget, cid, seen

    async def test_it_keeps_the_last_exchange_and_summarises_the_rest(
        self, api_client, db_session, monkeypatch
    ):
        budget, cid, seen = await self._chat(api_client, db_session, monkeypatch, 3)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/conversations/{cid}/summarise")
        assert response.status_code == 200
        detail = response.json()
        # Six messages; the summary covers the first four.
        assert detail["summarised_through_message_id"] == detail["messages"][3]["id"]
        assert "question 0" in seen["summarise"][0]["prompt"]
        assert "question 2" not in seen["summarise"][0]["prompt"]
        # The meter comes down at once rather than waiting for the next answer.
        assert detail["fill"] < 3096 / 4096
        # And what the model now works from can be read.
        assert detail["summary"] == "SUMMARY: asked about groceries."

        await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": "next", "conversation_id": cid}
        )
        sent = [m["content"] for m in seen["chat"][-1][1:]]
        assert "SUMMARY" in sent[0] and sent[1:] == ["question 2", "ok", "next"]

    async def test_a_chat_with_one_exchange_has_nothing_to_summarise(
        self, api_client, db_session, monkeypatch
    ):
        budget, cid, seen = await self._chat(api_client, db_session, monkeypatch, 1)
        response = await api_client.post(f"/api/v1/{budget.id}/ai/conversations/{cid}/summarise")
        assert response.status_code == 200
        assert response.json()["summarised_through_message_id"] is None
        assert seen["summarise"] == []

    async def test_a_failure_changes_nothing_and_says_so(self, api_client, db_session, monkeypatch):
        budget, cid, _ = await self._chat(
            api_client, db_session, monkeypatch, 3, summary=RuntimeError("model fell over")
        )
        response = await api_client.post(f"/api/v1/{budget.id}/ai/conversations/{cid}/summarise")
        assert response.status_code == 502
        assert "Nothing was changed" in response.json()["detail"]
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        assert detail["summarised_through_message_id"] is None

    async def test_another_budgets_chat_is_not_found(self, api_client, db_session, monkeypatch):
        budget, cid, _ = await self._chat(api_client, db_session, monkeypatch, 3)
        response = await api_client.post(f"/api/v1/{uuid.uuid4()}/ai/conversations/{cid}/summarise")
        assert response.status_code in (403, 404)

    async def test_it_is_refused_when_ai_is_off(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/conversations/{uuid.uuid4()}/summarise"
        )
        assert response.status_code == 403


class TestTheBudgetSnapshot:
    """What the model is told about the month before it looks anything up."""

    TODAY = date(2026, 9, 15)

    async def _overspent_budget(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        group = await create_category_group(db_session, budget, "Everyday")
        dining = await create_category(db_session, budget, group, "Dining")
        checking = await create_account(db_session, budget, "Harborstone Checking")
        await create_transaction(
            db_session, budget, checking, "-45.00", self.TODAY, category=dining
        )
        await db_session.flush()
        return budget

    async def _ask(self, api_client, budget):
        return await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={"message": "how am I doing?", "client_today": self.TODAY.isoformat()},
        )

    async def test_the_model_is_sent_this_months_figures(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        budget = await self._overspent_budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        await self._ask(api_client, budget)

        system = seen["chat"][0][0]
        assert system["role"] == "system"
        assert "Budget snapshot" in system["content"]
        sent = json.loads(
            next(line for line in system["content"].splitlines() if line.startswith("{"))
        )
        # The same figures the month lookup would return, not a second sum.
        ctx = await build_tool_context(db_session, budget.id, self.TODAY)
        looked_up = await handlers.get_budget_month(ctx, {})
        assert sent["month"] == "2026-09-01"
        assert sent["ready_to_assign"] == looked_up["ready_to_assign"]
        assert sent["total_overspent"] == looked_up["total_overspent"]
        assert sent["overspent"] == [
            {"category": "Dining", "group": "Everyday", "available": -45.0}
        ]

    async def test_it_is_read_again_on_every_message(self, api_client, db_session, monkeypatch):
        """Money moved between two questions has to be seen by the second."""
        await _enable_ai(api_client)
        budget = await self._overspent_budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        first = await self._ask(api_client, budget)
        cid = dict(_events(first.text))["start"]["conversation_id"]

        group = await create_category_group(db_session, budget, "Bills")
        fuel = await create_category(db_session, budget, group, "Fuel")
        checking = await create_account(db_session, budget, "Cascade Point HYSA")
        await create_transaction(db_session, budget, checking, "-20.00", self.TODAY, category=fuel)
        await db_session.flush()
        await api_client.post(
            f"/api/v1/{budget.id}/ai/chat",
            json={
                "message": "and now?",
                "conversation_id": cid,
                "client_today": self.TODAY.isoformat(),
            },
        )
        assert '"Fuel"' not in seen["chat"][0][0]["content"]
        assert '"Fuel"' in seen["chat"][1][0]["content"]

    async def test_a_snapshot_that_cannot_be_read_does_not_cost_the_answer(
        self, api_client, db_session, monkeypatch
    ):
        from igab.api.v1 import ai_chat

        async def broken(ctx, month):
            raise RuntimeError("summary unavailable")

        await _enable_ai(api_client)
        budget = await self._overspent_budget(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        monkeypatch.setattr(ai_chat, "month_grid", broken)
        response = await self._ask(api_client, budget)

        kinds = [name for name, _ in _events(response.text)]
        assert "error" not in kinds and "done" in kinds
        assert "Budget snapshot" not in seen["chat"][0][0]["content"]


class TestWhoIsAsking:
    """The chat log is the household's. Sign-in says whose "I" each message is."""

    async def _household(self, api_client, db_session):
        jane = api_client.test_user
        jane.display_name = "Jane Doe"
        sam = await create_user(db_session)
        sam.display_name = "Sam Rivera"
        budget = await _budget(api_client, db_session)
        await add_budget_member(db_session, budget, sam)
        await db_session.flush()
        return budget, jane, sam

    async def _setup(self, api_client, db_session, monkeypatch):
        await _enable_ai(api_client)
        household = await self._household(api_client, db_session)
        seen = _recording_model(monkeypatch)
        TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
        return (*household, seen)

    @staticmethod
    async def _ask(api_client, budget, message, cid=None):
        response = await api_client.post(
            f"/api/v1/{budget.id}/ai/chat", json={"message": message, "conversation_id": cid}
        )
        return dict(_events(response.text))["start"]["conversation_id"]

    async def test_the_model_is_told_who_is_asking(self, api_client, db_session, monkeypatch):
        budget, _, _, seen = await self._setup(api_client, db_session, monkeypatch)
        await self._ask(api_client, budget, "can I afford a bike?")
        system = seen["chat"][0][0]["content"]
        assert "The person asking is Jane Doe." in system

    async def test_the_model_is_handed_the_askers_own_envelopes(
        self, api_client, db_session, monkeypatch
    ):
        """By the envelope's name or its group's — and a different list for
        each person, from the same budget."""
        budget, _, sam, seen = await self._setup(api_client, db_session, monkeypatch)
        shared = await create_category_group(db_session, budget, "Everyday")
        await create_category(db_session, budget, shared, "Groceries")
        await create_category(db_session, budget, shared, "Jane's Hobbies")
        his = await create_category_group(db_session, budget, "Sam")
        await create_category(db_session, budget, his, "Fun Money")
        await db_session.flush()

        def own(call: int) -> list[str]:
            system = seen["chat"][call][0]["content"]
            sent = json.loads(next(line for line in system.splitlines() if line.startswith("{")))
            return [row["category"] for row in sent["own_envelopes"]]

        await self._ask(api_client, budget, "what is in my envelopes?")
        with as_user(sam):
            await self._ask(api_client, budget, "what is in my envelopes?")
        assert own(0) == ["Jane's Hobbies"]
        assert own(1) == ["Fun Money"]

    async def test_nobody_else_is_named_unless_the_message_names_them(
        self, api_client, db_session, monkeypatch
    ):
        budget, _, _, seen = await self._setup(api_client, db_session, monkeypatch)
        await self._ask(api_client, budget, "can I afford a bike?")
        await self._ask(api_client, budget, "can Sam afford a bike?")
        assert "Sam Rivera" not in seen["chat"][0][0]["content"]
        assert "Also in this household: Sam Rivera." in seen["chat"][1][0]["content"]

    async def test_someone_outside_the_budget_is_never_named(
        self, api_client, db_session, monkeypatch
    ):
        """Another account on the same install, with no access to this budget."""
        budget, _, _, seen = await self._setup(api_client, db_session, monkeypatch)
        stranger = await create_user(db_session)
        stranger.display_name = "Quillon"
        await db_session.flush()
        await self._ask(api_client, budget, "can Quillon afford a bike?")
        assert "Also in this household" not in seen["chat"][0][0]["content"]

    async def test_an_account_with_no_display_name_goes_by_its_email(
        self, api_client, db_session, monkeypatch
    ):
        budget, jane, _, seen = await self._setup(api_client, db_session, monkeypatch)
        jane.display_name = None
        await db_session.flush()
        await self._ask(api_client, budget, "hi")
        name = jane.email.split("@")[0]
        assert f"The person asking is {name}." in seen["chat"][0][0]["content"]

    async def test_a_chat_one_person_has_to_themself_carries_no_names(
        self, api_client, db_session, monkeypatch
    ):
        budget, _, _, seen = await self._setup(api_client, db_session, monkeypatch)
        cid = await self._ask(api_client, budget, "first")
        await self._ask(api_client, budget, "second", cid)
        sent = [m["content"] for m in seen["chat"][1] if m["role"] == "user"]
        assert sent == ["first", "second"]
        assert "More than one person" not in seen["chat"][1][0]["content"]

    async def test_a_second_person_continuing_a_chat_is_told_apart(
        self, api_client, db_session, monkeypatch
    ):
        budget, jane, sam, seen = await self._setup(api_client, db_session, monkeypatch)
        cid = await self._ask(api_client, budget, "can I afford a bike?")
        with as_user(sam):
            await self._ask(api_client, budget, "and can I?", cid)

        system, *rest = seen["chat"][1]
        assert "The person asking is Sam Rivera." in system["content"]
        # Jane wrote in this chat, so Sam's turn is told about her unprompted.
        assert "Also in this household: Jane Doe." in system["content"]
        assert "More than one person has written" in system["content"]
        assert [m["content"] for m in rest if m["role"] == "user"] == [
            "Jane Doe: can I afford a bike?",
            "Sam Rivera: and can I?",
        ]

        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{cid}")).json()
        asked = [(m["user_name"], m["user_id"]) for m in detail["messages"] if m["role"] == "user"]
        assert asked == [("Jane Doe", str(jane.id)), ("Sam Rivera", str(sam.id))]
        # Answers have no writer.
        assert all(m["user_id"] is None for m in detail["messages"] if m["role"] == "assistant")
        # The chat is still Jane's: she started it.
        assert (detail["user_name"], detail["user_id"]) == ("Jane Doe", str(jane.id))

    async def test_the_list_says_who_started_each_chat_and_shows_everyones(
        self, api_client, db_session, monkeypatch
    ):
        budget, _, sam, _ = await self._setup(api_client, db_session, monkeypatch)
        await self._ask(api_client, budget, "mine")
        with as_user(sam):
            await self._ask(api_client, budget, "his")
            listed = (await api_client.get(f"/api/v1/{budget.id}/ai/conversations")).json()
        assert {(c["title"], c["user_name"]) for c in listed} == {
            ("mine", "Jane Doe"),
            ("his", "Sam Rivera"),
        }

    async def test_a_summary_on_request_is_given_the_names(
        self, api_client, db_session, monkeypatch
    ):
        budget, _, sam, seen = await self._setup(api_client, db_session, monkeypatch)
        cid = await self._ask(api_client, budget, "I want a bike.")
        with as_user(sam):
            await self._ask(api_client, budget, "I want a kayak.", cid)
        await self._ask(api_client, budget, "which is cheaper?", cid)
        resp = await api_client.post(f"/api/v1/{budget.id}/ai/conversations/{cid}/summarise")
        assert resp.status_code == 200, resp.text
        prompt = seen["summarise"][0]["prompt"]
        assert "Jane Doe: I want a bike." in prompt
        assert "Sam Rivera: I want a kayak." in prompt
