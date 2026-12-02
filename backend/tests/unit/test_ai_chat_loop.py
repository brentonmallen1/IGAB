"""The chat turn, driven against a fake model.

What matters here is not that a model answers well — it is that the loop stays
bounded, records what it did, and never lets a tool failure end the stream.
"""

import asyncio

import pytest

from igab.ai import chat as chat_engine
from igab.ai.context import AICallContext
from igab.ai.gateway import AIGateway
from igab.ai.prompts import render_page_context
from igab.ai.tools import executor


class FakeClient:
    """Stands in for OllamaClient, replaying scripted responses."""

    def __init__(self, replies: list[dict]) -> None:
        self.replies = list(replies)
        self.model = "gemma4:test"
        self.host = "http://localhost:11434"
        self.last_meta: dict = {}
        self.calls: list[dict] = []

    async def chat_stream(self, messages, *, tools=None, think=None, options=None, timeout=120.0):
        self.calls.append({"messages": list(messages), "tools": tools})
        reply = self.replies.pop(0) if self.replies else {"message": {"content": "done"}}
        message = reply["message"]
        if message.get("thinking"):
            yield "thinking", message["thinking"]
        # Two pieces, so a test can tell a stream from one final lump.
        text = message.get("content") or ""
        half = len(text) // 2
        for piece in (text[:half], text[half:]):
            if piece:
                yield "content", piece
        self.last_meta = {"prompt_eval_count": 10, "eval_count": 5}
        if message.get("thinking"):
            self.last_meta["thinking"] = message["thinking"]
        yield "message", {k: v for k, v in message.items() if k != "thinking"}


def _text(content: str) -> dict:
    return {"message": {"content": content}}


def _tool(name: str, arguments: dict) -> dict:
    return {
        "message": {
            "content": "",
            "tool_calls": [{"function": {"name": name, "arguments": arguments}}],
        }
    }


async def _run(
    client, tool_ctx=None, use_tools=True, given=()
) -> tuple[list, chat_engine.ChatOutcome]:
    outcome = chat_engine.ChatOutcome()
    events = []
    async for event in chat_engine.run_turn(
        gateway=AIGateway(settings=None),  # type: ignore[arg-type]
        client=client,
        tool_ctx=tool_ctx,
        messages=[{"role": "user", "content": "why is Groceries overspent?"}],
        context=AICallContext(feature="chat"),
        use_tools=use_tools,
        outcome=outcome,
        given=given,
    ):
        events.append(event)
    return events, outcome


class TestAPlainAnswer:
    async def test_a_model_that_just_answers(self):
        events, outcome = await _run(FakeClient([_text("Two shops posted late.")]))
        kinds = [e.type for e in events]
        assert "token" in kinds and "usage" in kinds
        assert outcome.content == "Two shops posted late."

    async def test_the_system_prompt_is_lifted_onto_the_record(self):
        """The transparency view has a section for it and reads this field
        rather than digging through the transcript."""
        outcome = chat_engine.ChatOutcome()
        async for _ in chat_engine.run_turn(
            gateway=AIGateway(settings=None),  # type: ignore[arg-type]
            client=FakeClient([_text("hi")]),
            tool_ctx=None,
            messages=[
                {"role": "system", "content": "You are the assistant."},
                {"role": "user", "content": "hello"},
            ],
            context=AICallContext(feature="chat"),
            use_tools=False,
            outcome=outcome,
        ):
            pass
        assert outcome.call_results[0].system == "You are the assistant."

    async def test_token_counts_reach_the_record(self):
        _, outcome = await _run(FakeClient([_text("hi")]))
        assert outcome.call_results[0].prompt_tokens == 10
        assert outcome.call_results[0].completion_tokens == 5

    async def test_tools_are_not_offered_when_unsupported(self):
        client = FakeClient([_text("hi")])
        await _run(client, use_tools=False)
        assert client.calls[0]["tools"] is None


class TestToolCalls:
    async def test_a_tool_call_is_announced_before_and_after(self, monkeypatch):
        """The panel shows what it reached for while it runs, then what came
        back — a wrong lookup is caught next to the answer it produced."""

        async def fake_run(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            return ToolInvocation(
                name=name,
                arguments=arguments,
                resolved_arguments={"months": 3},
                delegates_to="ReportService.spending_by_category",
                result={"rows": []},
                row_count=0,
            )

        monkeypatch.setattr(executor, "run", fake_run)
        client = FakeClient(
            [_tool("spending_by_category", {"months": "3"}), _text("You spent less.")]
        )
        events, outcome = await _run(client, tool_ctx=object())
        kinds = [e.type for e in events]
        assert kinds.index("tool_call") < kinds.index("tool_result")
        result_event = next(e for e in events if e.type == "tool_result")
        # Raw beside resolved: the difference is where a bad model is visible.
        assert result_event.data["arguments"] == {"months": "3"}
        assert result_event.data["resolved_arguments"] == {"months": 3}
        assert result_event.data["delegates_to"] == "ReportService.spending_by_category"
        assert outcome.content == "You spent less."

    async def test_the_same_call_twice_is_answered_from_cache(self, monkeypatch):
        """The cheapest loop a small model falls into."""
        runs: list[str] = []

        async def counting_run(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            runs.append(name)
            return ToolInvocation(name=name, arguments=arguments, result={"rows": []})

        monkeypatch.setattr(executor, "run", counting_run)
        client = FakeClient(
            [
                _tool("list_categories", {}),
                _tool("list_categories", {}),
                _text("Here you go."),
            ]
        )
        _, outcome = await _run(client, tool_ctx=object())
        assert runs == ["list_categories"]  # ran once
        assert len(outcome.tool_invocations) == 2  # recorded twice
        assert "already asked" in outcome.tool_invocations[1].result["note"]

    async def test_a_tool_that_fails_does_not_end_the_stream(self, monkeypatch):
        async def failing(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            return ToolInvocation(
                name=name, arguments=arguments, error="boom", result={"error": "boom"}
            )

        monkeypatch.setattr(executor, "run", failing)
        client = FakeClient([_tool("list_categories", {}), _text("I could not look that up.")])
        events, outcome = await _run(client, tool_ctx=object())
        assert outcome.content == "I could not look that up."
        assert any(e.type == "tool_result" and e.data["error"] for e in events)


class TestTheLoopIsBounded:
    async def test_the_last_turn_drops_the_tools(self, monkeypatch):
        """A stream that ends with no assistant text reads as a crash, so the
        model is forced to answer in prose rather than simply stopped."""

        async def always(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            return ToolInvocation(name=name, arguments=arguments, result={"n": len(ctx or [])})

        monkeypatch.setattr(executor, "run", always)
        # A model that never stops asking.
        client = FakeClient([_tool("list_categories", {"i": i}) for i in range(10)])
        events, outcome = await _run(client, tool_ctx=[])
        assert client.calls[-1]["tools"] is None
        assert outcome.content  # it says something
        kinds = [e.type for e in events]
        assert "token" in kinds
        # The answer is checked before the turn is called finished.
        assert kinds[-1] == "grounding"

    async def test_the_call_cap_is_checked_per_call_not_per_turn(self, monkeypatch):
        """A model can ask for a dozen tools in one message. Reading the cap
        only between turns let every one of them run."""
        runs: list[str] = []

        async def counting(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            runs.append(name)
            return ToolInvocation(name=name, arguments=arguments, result={"n": len(runs)})

        monkeypatch.setattr(executor, "run", counting)
        many = {
            "message": {
                "content": "",
                "tool_calls": [
                    {"function": {"name": "list_categories", "arguments": {"i": i}}}
                    for i in range(20)
                ],
            }
        }
        client = FakeClient([many, _text("done")])
        await _run(client, tool_ctx=object())
        assert len(runs) <= executor.MAX_TOOL_CALLS

    async def test_turn_and_call_caps_are_real(self):
        assert executor.MAX_TURNS >= 2
        assert executor.MAX_TOOL_CALLS >= 4


class TestTheAnswerIsChecked:
    """The prompt asks the model not to invent a figure. This is the part that
    checks whether it did."""

    async def test_a_grounded_answer_is_reported_clean(self, monkeypatch):
        async def lookup(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            return ToolInvocation(
                name=name, arguments=arguments, result={"rows": [{"total": 120.0}]}
            )

        monkeypatch.setattr(executor, "run", lookup)
        client = FakeClient(
            [_tool("spending_by_category", {}), _text("Groceries came to $120.00.")]
        )
        events, outcome = await _run(client, tool_ctx=object())
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["unsupported"] == []
        assert grounding.data["grounded"] == 1
        assert outcome.grounding is not None

    async def test_a_figure_from_the_snapshot_needs_no_lookup(self):
        """It was given Ready to Assign up front. Quoting it is not "figures
        without looking anything up", which is what zero sources is shown as."""
        events, _ = await _run(
            FakeClient([_text("Ready to Assign is $310.00 in September.")]),
            given=[{"month": "2026-09-01", "ready_to_assign": 310.0}],
        )
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["unsupported"] == []
        assert grounding.data["grounded"] == 1
        assert grounding.data["lookups"] == 1

    async def test_a_figure_beside_the_snapshot_is_still_named(self):
        events, _ = await _run(
            FakeClient([_text("Groceries has $88.00 left.")]),
            given=[{"month": "2026-09-01", "ready_to_assign": 310.0}],
        )
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["unsupported"] == ["$88.00"]

    async def test_with_nothing_given_and_nothing_looked_up_there_are_no_sources(self):
        events, _ = await _run(FakeClient([_text("Ready to Assign is $310.00.")]))
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["lookups"] == 0
        assert grounding.data["unsupported"] == ["$310.00"]

    async def test_an_invented_figure_is_named(self, monkeypatch):
        async def lookup(ctx, name, arguments):
            from igab.ai.context import ToolInvocation

            return ToolInvocation(
                name=name, arguments=arguments, result={"rows": [{"total": 120.0}]}
            )

        monkeypatch.setattr(executor, "run", lookup)
        client = FakeClient(
            [_tool("spending_by_category", {}), _text("Groceries came to $4,182.33.")]
        )
        events, _ = await _run(client, tool_ctx=object())
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["unsupported"] == ["$4,182.33"]

    async def test_figures_with_no_lookups_are_reported(self):
        """The worst case: numbers with nothing behind them."""
        events, _ = await _run(FakeClient([_text("You spent $500.00.")]), use_tools=False)
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["lookups"] == 0
        assert grounding.data["unsupported"] == ["$500.00"]

    async def test_an_answer_with_no_figures_claims_nothing(self):
        events, _ = await _run(FakeClient([_text("I could not find that.")]), use_tools=False)
        grounding = next(e for e in events if e.type == "grounding")
        assert grounding.data["figures"] == 0
        assert grounding.data["unsupported"] == []


class TestCancellation:
    async def test_a_cancelled_call_is_recorded_and_re_raised(self):
        """Closing the panel is not an error. Recording it as one fabricates a
        failure, and swallowing it stops the request unwinding."""

        class Cancelling(FakeClient):
            async def chat_stream(self, *a, **k):
                raise asyncio.CancelledError()
                yield  # an async generator, as the real one is

        outcome = chat_engine.ChatOutcome()
        with pytest.raises(asyncio.CancelledError):
            async for _ in chat_engine.run_turn(
                gateway=AIGateway(settings=None),  # type: ignore[arg-type]
                client=Cancelling([]),
                tool_ctx=None,
                messages=[{"role": "user", "content": "q"}],
                context=AICallContext(feature="chat"),
                use_tools=False,
                outcome=outcome,
            ):
                pass
        assert outcome.call_results[0].status == "cancelled"
        assert outcome.error is None


class TestFailure:
    async def test_a_transport_error_becomes_one_readable_event(self):
        class Broken(FakeClient):
            async def chat_stream(self, *a, **k):
                import httpx

                raise httpx.ConnectError("refused")
                yield  # an async generator, as the real one is

        events, outcome = await _run(Broken([]))
        assert events[-1].type == "error"
        assert "Ollama" in events[-1].data["message"]
        assert outcome.call_results[0].status == "error"

    async def test_the_message_never_leaks_the_host(self):
        """A connection error's repr carries host and port; that belongs in
        the log, not in a chat bubble."""

        class Broken(FakeClient):
            async def chat_stream(self, *a, **k):
                import httpx

                raise httpx.ConnectError("connection refused to 10.0.0.5:11434")
                yield  # an async generator, as the real one is

        events, _ = await _run(Broken([]))
        assert "10.0.0.5" not in events[-1].data["message"]


class TestPageContextBecomesOneSentence:
    def test_a_known_page(self):
        assert "budget grid" in render_page_context({"kind": "budget", "month": "2026-09"})

    def test_selected_envelopes_are_named(self):
        rendered = render_page_context(
            {"kind": "budget", "month": "2026-09", "selected_category_names": ["Groceries"]}
        )
        assert "Groceries" in rendered

    def test_an_unknown_page_says_nothing(self):
        """A wrong statement about what someone is looking at is worse than
        no statement."""
        assert render_page_context({"kind": "spaceship"}) == ""

    def test_no_context_says_nothing(self):
        assert render_page_context(None) == ""

    def test_a_page_missing_its_field_says_nothing(self):
        assert render_page_context({"kind": "reports"}) == ""

    @pytest.mark.parametrize(
        "kind",
        ["accounts", "transactions", "liabilities", "guide", "payees", "settings"],
    )
    def test_every_simple_page_has_a_phrase(self, kind: str):
        assert render_page_context({"kind": kind})


class TestStreaming:
    """The answer reaches the panel as it is written, not once at the end."""

    async def test_the_answer_arrives_in_pieces_that_add_up(self):
        events, outcome = await _run(FakeClient([_text("Two shops posted late.")]))
        pieces = [e.data["delta"] for e in events if e.type == "token"]
        assert len(pieces) > 1
        assert "".join(pieces) == outcome.content == "Two shops posted late."

    async def test_thinking_streams_and_is_timed(self):
        reply = {"message": {"thinking": "Check November first.", "content": "It is over."}}
        events, outcome = await _run(FakeClient([reply]))
        kinds = [e.type for e in events]
        # Reasoning, then the moment it ended, then the prose.
        assert kinds.index("thinking") < kinds.index("thought") < kinds.index("token")
        thought = next(e for e in events if e.type == "thought")
        assert thought.data["ms"] == outcome.thinking_ms >= 0
        assert outcome.thinking == "Check November first."

    async def test_no_thinking_means_no_thought_event(self):
        events, outcome = await _run(FakeClient([_text("hi")]))
        assert "thought" not in [e.type for e in events]
        assert outcome.thinking_ms == 0

    async def test_every_rounds_thinking_is_kept(self, monkeypatch):
        """The panel was shown all of it as it streamed; a stored message that
        kept only the last round would reopen showing less than was seen."""
        monkeypatch.setattr(executor, "run", _ok_tool)
        first = _tool("get_budget_month", {"month": "2026-11"})
        first["message"]["thinking"] = "I need the month."
        second = {"message": {"thinking": "Now the answer.", "content": "Over by a little."}}
        events, outcome = await _run(FakeClient([first, second]))
        assert outcome.thinking == "I need the month.\n\nNow the answer."
        # Thought, then went straight to a tool: still closed and counted.
        assert [e.type for e in events].count("thought") == 2

    async def test_prose_before_a_tool_call_is_taken_back(self, monkeypatch):
        """A model that narrates on its way to a lookup has not answered, and
        that prose was already on screen as if it had."""
        monkeypatch.setattr(executor, "run", _ok_tool)
        chatty = _tool("get_budget_month", {"month": "2026-11"})
        chatty["message"]["content"] = "Let me look that up."
        events, outcome = await _run(FakeClient([chatty, _text("Over by a little.")]))
        kinds = [e.type for e in events]
        assert kinds.index("retract") < kinds.index("tool_call")
        after = "".join(
            e.data["delta"] for e in events[kinds.index("retract") :] if e.type == "token"
        )
        assert after == outcome.content == "Over by a little."

    async def test_a_plain_answer_is_never_taken_back(self):
        events, _ = await _run(FakeClient([_text("hi there")]))
        assert "retract" not in [e.type for e in events]


async def _ok_tool(ctx, name, arguments):
    from igab.ai.context import ToolInvocation

    return ToolInvocation(
        name=name, arguments=arguments, resolved_arguments=arguments, result={"rows": []}
    )


class TestARoundThatNeverEnds:
    """A model stuck repeating itself sends a piece every few milliseconds and
    never finishes. The per-piece timeout never fires; the round has to."""

    class Runaway(FakeClient):
        def __init__(self) -> None:
            super().__init__([])
            self.closed = False

        async def chat_stream(self, messages, **kwargs):
            try:
                while True:
                    yield "content", "Groceries: $1.00\n"
                    await asyncio.sleep(0.01)
            finally:
                self.closed = True

    async def _run(self, monkeypatch, timeout):
        client = self.Runaway()
        outcome = chat_engine.ChatOutcome()
        events = []
        async for event in chat_engine.run_turn(
            gateway=AIGateway(settings=None),  # type: ignore[arg-type]
            client=client,
            tool_ctx=None,
            messages=[{"role": "user", "content": "list everything"}],
            context=AICallContext(feature="chat"),
            use_tools=False,
            timeout=timeout,
            outcome=outcome,
        ):
            events.append(event)
        return client, events, outcome

    async def test_it_is_stopped_and_the_user_is_told_why(self, monkeypatch):
        client, events, outcome = await self._run(monkeypatch, timeout=0.05)
        assert events[-1].type == "error"
        assert "kept going without finishing" in events[-1].data["message"]
        assert outcome.error is not None

    async def test_the_connection_is_closed_so_the_model_stops(self, monkeypatch):
        client, _, _ = await self._run(monkeypatch, timeout=0.05)
        assert client.closed

    async def test_it_is_recorded_as_a_failed_call(self, monkeypatch):
        _, _, outcome = await self._run(monkeypatch, timeout=0.05)
        assert [r.status for r in outcome.call_results] == ["error"]
