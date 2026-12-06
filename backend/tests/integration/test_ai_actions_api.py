"""The assistant proposing a change, and a person deciding it.

Driven with a scripted model, so what is asserted is the part that must not
depend on a model behaving: nothing is written until a person confirms, the
settings decide what is offered and what applies unasked, a confirmed change
is exactly what the card showed, and it undoes as one step.
"""

import json
import uuid
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.ai.tools import executor
from igab.ai.tools.context import build_tool_context
from igab.db.models import AIAction, BudgetAssignment
from igab.services import ai_service as ai_service_module
from igab.services.budget_service_factory import budget_service_for

from .factories import (
    add_budget_member,
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_transaction,
    create_user,
)
from .test_ai_chat_api import _events
from .test_budget_membership import as_user

TODAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)


def _tool(name: str, arguments: dict) -> dict:
    return {
        "message": {
            "content": "",
            "tool_calls": [{"function": {"name": name, "arguments": arguments}}],
        }
    }


def _say(text: str) -> dict:
    return {"message": {"content": text}}


@pytest.fixture
async def chat(api_client, db_session, monkeypatch):
    """A budget with money in it, AI on, and a model that says what it is told.

    Returns an object whose `ask` sends one message through the real endpoint
    with a script of replies, and which records the tools each round offered.
    """
    from igab.integrations.ollama.client import OllamaClient

    budget = await create_budget(db_session, api_client.test_user)
    everyday = await create_category_group(db_session, budget, "Everyday")
    groceries = await create_category(db_session, budget, everyday, "Groceries")
    dining = await create_category(db_session, budget, everyday, "Dining Out")
    fun = await create_category(db_session, budget, everyday, "Fun Money")
    checking = await create_account(db_session, budget, "Harborstone Checking")
    await create_transaction(db_session, budget, checking, "1000.00", date(2026, 9, 1))
    await create_budget_assignment(db_session, budget, groceries, MONTH, "400.00")
    await create_budget_assignment(db_session, budget, fun, MONTH, "100.00")
    await create_budget_assignment(db_session, budget, dining, MONTH, "20.00")
    await create_transaction(db_session, budget, checking, "-65.00", TODAY, category=dining)
    await db_session.flush()
    await api_client.put("/api/v1/settings/ai_enabled", json={"value": "true"})

    class Chat:
        def __init__(self) -> None:
            self.budget = budget
            self.categories = {"Groceries": groceries, "Dining Out": dining, "Fun Money": fun}
            self.offered: list[list[str]] = []
            self.sent: list[list[dict]] = []
            self.queue: list[dict] = []
            self.cid: str | None = None

        async def allow(self, **modes: str) -> None:
            await api_client.put("/api/v1/settings/ai_actions_enabled", json={"value": "true"})
            for kind, mode in modes.items():
                await api_client.put(f"/api/v1/settings/ai_action_{kind}", json={"value": mode})

        async def ask(self, message: str, *replies: dict) -> list[tuple[str, dict]]:
            self.queue = list(replies)
            body = {"message": message, "client_today": TODAY.isoformat()}
            if self.cid:
                body["conversation_id"] = self.cid
            response = await api_client.post(f"/api/v1/{budget.id}/ai/chat", json=body)
            events = _events(response.text)
            self.cid = dict(events)["start"]["conversation_id"]
            return events

        async def assigned(self, name: str) -> Decimal:
            row = await db_session.scalar(
                select(BudgetAssignment.assigned).where(
                    BudgetAssignment.category_id == self.categories[name].id,
                    BudgetAssignment.month == MONTH,
                )
            )
            return row or Decimal("0")

        async def actions(self) -> list[dict]:
            detail = (
                await api_client.get(f"/api/v1/{budget.id}/ai/conversations/{self.cid}")
            ).json()
            return [a for m in detail["messages"] for a in m["actions"]]

        async def decide(self, action_id: str, verdict: str, today: str | None = None):
            return await api_client.post(
                f"/api/v1/{budget.id}/ai/actions/{action_id}/{verdict}",
                json={"client_today": today} if today else None,
            )

    harness = Chat()

    async def fake_chat_stream(self, messages, *, tools=None, **kwargs):
        harness.sent.append(list(messages))
        harness.offered.append([t["function"]["name"] for t in tools or []])
        reply = harness.queue.pop(0) if harness.queue else _say("done")
        message = reply["message"]
        if message.get("content"):
            yield "content", message["content"]
        self.last_meta = {"prompt_eval_count": 100, "eval_count": 10}
        yield "message", message

    async def fake_caps(self, model=None):
        return ["completion", "tools"]

    monkeypatch.setattr(OllamaClient, "chat_stream", fake_chat_stream)
    monkeypatch.setattr(OllamaClient, "capabilities", fake_caps)
    # What a model can do is cached per process; another test's model that
    # cannot call tools must not be the one this chat is judged by.
    ai_service_module.invalidate_capabilities()
    # Imported here, not at the top: a test class imported into a module is
    # collected again there, and its tests would run a second time in this one.
    from .test_ai_chat_api import TestTheStreamsOwnSession

    TestTheStreamsOwnSession._own_session(monkeypatch, db_session)
    yield harness
    # And not left behind for the next test's model either.
    ai_service_module.invalidate_capabilities()


MOVE = _tool(
    "propose_move_money",
    {"from_envelope": "Fun Money", "to_envelope": "Groceries", "amount": 40},
)


def _action(events: list[tuple[str, dict]]) -> dict:
    return next(data for name, data in events if name == "action")


def _result(chat, n: int = -1) -> dict:
    """What the model was told a tool returned, from the round after it."""
    tool_messages = [m for m in chat.sent[n] if m["role"] == "tool"]
    return json.loads(tool_messages[-1]["content"])


class TestOffUnlessSwitchedOn:
    async def test_by_default_the_model_is_given_no_way_to_change_anything(self, chat):
        await chat.ask("move $40 from Fun Money to Groceries", _say("I can't do that."))
        assert not [t for t in chat.offered[0] if t.startswith("propose_")]
        assert "You can propose changes to this budget" not in chat.sent[0][0]["content"]

    async def test_and_a_model_that_names_the_tool_anyway_gets_nowhere(self, chat, db_session):
        await chat.ask("move it", MOVE, _say("I could not."))
        assert "No tool named" in _result(chat)["error"]
        assert await chat.assigned("Groceries") == Decimal("400.00")
        assert (await db_session.execute(select(AIAction))).scalars().all() == []

    async def test_one_kind_set_to_never_is_not_offered(self, chat):
        await chat.allow(set_assigned="never")
        await chat.ask("hi", _say("hello"))
        assert "propose_move_money" in chat.offered[0]
        assert "propose_cover_overspending" in chat.offered[0]
        assert "propose_set_assigned" not in chat.offered[0]
        assert "propose_set_assigned" not in chat.sent[0][0]["content"]

    async def test_the_status_says_how_much_it_may_do(self, chat, api_client):
        assert (await api_client.get("/api/v1/ai/status")).json()["chat_trust"] == "none"
        await chat.allow()
        assert (await api_client.get("/api/v1/ai/status")).json()["chat_trust"] == "confirm"
        await chat.allow(move_money="always")
        assert (await api_client.get("/api/v1/ai/status")).json()["chat_trust"] == "unasked"

    async def test_the_settings_refuse_a_mode_nobody_defined(self, api_client):
        resp = await api_client.put("/api/v1/settings/ai_action_move_money", json={"value": "yes"})
        assert resp.status_code == 422
        resp = await api_client.put("/api/v1/settings/ai_actions_enabled", json={"value": "on"})
        assert resp.status_code == 422

    async def test_the_mcp_door_cannot_propose_whatever_the_settings(self, chat, db_session):
        """Its context carries no means to, so the name does not resolve."""
        await chat.allow(move_money="always")
        ctx = await build_tool_context(db_session, chat.budget.id, TODAY)
        ran = await executor.run(
            ctx, "propose_move_money", MOVE["message"]["tool_calls"][0]["function"]["arguments"]
        )
        assert "No tool named" in ran.error
        assert await chat.assigned("Groceries") == Decimal("400.00")


class TestAProposalWaitsForAPerson:
    async def test_proposing_writes_nothing(self, chat):
        await chat.allow()
        events = await chat.ask("move $40 from Fun Money to Groceries", MOVE, _say("Proposed."))
        assert await chat.assigned("Groceries") == Decimal("400.00")
        assert await chat.assigned("Fun Money") == Decimal("100.00")
        assert _action(events) | {"id": "x"} == {
            "id": "x",
            "kind": "move_money",
            "status": "pending",
            "auto": False,
            "amount": "40.00",
            "month": "2026-09-01",
            "from_name": "Fun Money",
            "to_name": "Groceries",
            "previous": None,
            "cooling_days": None,
            "vendor": None,
            "tags": [],
            "note": None,
            "url": None,
            "description": None,
            "wish_id": None,
            "error": None,
            "batch_id": None,
        }

    async def test_the_model_is_told_it_has_not_happened(self, chat):
        await chat.allow()
        await chat.ask("move it", MOVE, _say("Proposed."))
        told = _result(chat)
        assert told["status"] == "awaiting_confirmation"
        assert "Nothing has changed yet" in told["note"]
        assert told["proposed"] == "move 40.00 from Fun Money to Groceries, September 2026"

    async def test_it_is_kept_with_the_answer_that_proposed_it(self, chat):
        await chat.allow()
        await chat.ask("move it", MOVE, _say("Proposed."))
        (action,) = await chat.actions()
        assert (action["status"], action["amount"], action["to_name"]) == (
            "pending",
            40.0,
            "Groceries",
        )

    async def test_confirm_applies_exactly_what_was_shown(self, chat):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        resp = await chat.decide(action["id"], "confirm")
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "applied"
        assert resp.json()["batch_id"]
        assert await chat.assigned("Groceries") == Decimal("440.00")
        assert await chat.assigned("Fun Money") == Decimal("60.00")

    async def test_a_confirmed_change_undoes_as_one_step(self, chat, api_client):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        batch = (await chat.decide(action["id"], "confirm")).json()["batch_id"]
        undo = await api_client.post(f"/api/v1/{chat.budget.id}/changes/batch/{batch}/undo")
        assert undo.status_code == 200, undo.text
        assert await chat.assigned("Groceries") == Decimal("400.00")
        assert await chat.assigned("Fun Money") == Decimal("100.00")

    async def test_cancel_changes_nothing_and_ends_it(self, chat):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        resp = await chat.decide(action["id"], "cancel")
        assert resp.json()["status"] == "cancelled"
        assert await chat.assigned("Groceries") == Decimal("400.00")
        assert (await chat.decide(action["id"], "confirm")).status_code == 409

    async def test_a_second_confirm_does_not_move_the_money_twice(self, chat):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        assert (await chat.decide(action["id"], "confirm")).status_code == 200
        again = await chat.decide(action["id"], "confirm")
        assert again.status_code == 409
        assert "already applied" in again.json()["detail"]
        assert await chat.assigned("Groceries") == Decimal("440.00")

    async def test_it_cannot_be_confirmed_after_the_household_switched_it_off(
        self, chat, api_client
    ):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        await api_client.put("/api/v1/settings/ai_actions_enabled", json={"value": "false"})
        assert (await chat.decide(action["id"], "confirm")).status_code == 403
        assert await chat.assigned("Groceries") == Decimal("400.00")
        # Cancelling it is still allowed.
        assert (await chat.decide(action["id"], "cancel")).status_code == 200

    async def test_another_budget_cannot_reach_it(self, chat, api_client, db_session):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        other = await create_budget(db_session, api_client.test_user)
        await db_session.flush()
        resp = await api_client.post(f"/api/v1/{other.id}/ai/actions/{action['id']}/confirm")
        assert resp.status_code == 404
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_someone_outside_the_budget_cannot_confirm(self, chat, db_session):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        stranger = await create_user(db_session)
        with as_user(stranger):
            assert (await chat.decide(action["id"], "confirm")).status_code == 404
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_anyone_in_the_household_can_and_is_recorded(self, chat, db_session):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        partner = await create_user(db_session)
        await add_budget_member(db_session, chat.budget, partner)
        with as_user(partner):
            assert (await chat.decide(action["id"], "confirm")).status_code == 200
        row = await db_session.get(AIAction, uuid.UUID(action["id"]))
        assert row.decided_by == partner.id
        assert row.asked_by != partner.id

    async def test_a_budget_refusal_leaves_it_pending_to_try_again(self, chat, db_session):
        """The budget's own guards decide, with the budget's own words: the
        envelope was archived between the proposal and the Confirm."""
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        chat.categories["Groceries"].is_archived = True
        await db_session.flush()

        resp = await chat.decide(action["id"], "confirm")
        assert resp.status_code == 400
        assert resp.json()["detail"]
        assert await chat.assigned("Fun Money") == Decimal("100.00")
        assert (await chat.actions())[0]["status"] == "pending"

        # Put right, the same card can be confirmed.
        chat.categories["Groceries"].is_archived = False
        await db_session.flush()
        assert (await chat.decide(action["id"], "confirm")).status_code == 200
        assert await chat.assigned("Groceries") == Decimal("440.00")

    async def test_an_envelope_archived_before_the_proposal_cannot_be_named(self, chat, db_session):
        await chat.allow(move_money="always")
        chat.categories["Groceries"].is_archived = True
        await db_session.flush()
        await chat.ask("move it", MOVE, _say("It is gone."))
        assert _result(chat)["status"] == "not_proposed"
        assert await chat.assigned("Fun Money") == Decimal("100.00")

    async def test_an_unasked_change_the_budget_refuses_is_over(self, chat, monkeypatch):
        """Nobody is there to press Confirm again, so it does not linger."""
        from igab.domain.exceptions import InvariantViolation
        from igab.services.budget_service import BudgetService

        async def closed(self, *args, **kwargs):
            raise InvariantViolation("That month is closed.")

        await chat.allow(move_money="always")
        monkeypatch.setattr(BudgetService, "move_money", closed)
        action = _action(await chat.ask("move it", MOVE, _say("It failed.")))
        assert (action["status"], action["auto"]) == ("failed", True)
        assert action["error"] == "That month is closed."
        assert _result(chat)["status"] == "failed"
        assert await chat.assigned("Fun Money") == Decimal("100.00")

    async def test_the_next_turn_is_told_what_became_of_it(self, chat):
        await chat.allow()
        action = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        await chat.ask("and?", _say("Still waiting."))
        earlier = next(m["content"] for m in chat.sent[-1] if m["role"] == "assistant")
        assert "NOT DONE YET" in earlier

        await chat.decide(action["id"], "confirm")
        await chat.ask("did it go through?", _say("Yes."))
        earlier = next(m["content"] for m in chat.sent[-1] if m["role"] == "assistant")
        assert "You proposed to move 40.00 from Fun Money to Groceries" in earlier
        assert "DONE. It was applied" in earlier


class TestWhatAProposalMayName:
    async def test_a_near_miss_of_a_name_is_refused(self, chat, db_session):
        await chat.allow(move_money="always")
        await chat.ask(
            "move it",
            _tool(
                "propose_move_money",
                {"from_envelope": "Fun", "to_envelope": "Groceries", "amount": 40},
            ),
            _say("I need the exact name."),
        )
        told = _result(chat)
        assert told["status"] == "not_proposed"
        assert "Did you mean: Fun Money" in told["error"]
        assert (await db_session.execute(select(AIAction))).scalars().all() == []
        assert await chat.assigned("Groceries") == Decimal("400.00")

    @pytest.mark.parametrize("amount", [0, -40, "lots"])
    async def test_an_amount_that_is_not_one_is_refused(self, chat, amount):
        await chat.allow(move_money="always")
        await chat.ask(
            "move it",
            _tool(
                "propose_move_money",
                {"from_envelope": "Fun Money", "to_envelope": "Groceries", "amount": amount},
            ),
            _say("No."),
        )
        assert _result(chat)["status"] in ("not_proposed", None) or "error" in _result(chat)
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_money_can_come_from_ready_to_assign(self, chat):
        await chat.allow()
        action = _action(
            await chat.ask(
                "assign it",
                _tool(
                    "propose_move_money",
                    {"from_envelope": "Ready to Assign", "to_envelope": "Groceries", "amount": 25},
                ),
                _say("Proposed."),
            )
        )
        assert action["from_name"] == "Ready to Assign"
        await chat.decide(action["id"], "confirm")
        assert await chat.assigned("Groceries") == Decimal("425.00")
        assert await chat.assigned("Fun Money") == Decimal("100.00")

    async def test_the_same_envelope_twice_is_refused(self, chat):
        await chat.allow()
        await chat.ask(
            "move it",
            _tool(
                "propose_move_money",
                {"from_envelope": "Groceries", "to_envelope": "groceries", "amount": 5},
            ),
            _say("No."),
        )
        assert _result(chat)["error"] == "Choose two different envelopes."


class TestSettingAnAssignedAmount:
    CALL = _tool("propose_set_assigned", {"envelope": "Groceries", "amount": 450})

    async def test_the_card_says_what_it_was(self, chat):
        await chat.allow()
        action = _action(await chat.ask("make it 450", self.CALL, _say("Proposed.")))
        assert (action["kind"], action["amount"], action["previous"]) == (
            "set_assigned",
            "450.00",
            "400.00",
        )
        await chat.decide(action["id"], "confirm")
        assert await chat.assigned("Groceries") == Decimal("450.00")

    async def test_it_can_be_set_to_nothing(self, chat):
        await chat.allow()
        action = _action(
            await chat.ask(
                "zero it",
                _tool("propose_set_assigned", {"envelope": "Fun Money", "amount": 0}),
                _say("Proposed."),
            )
        )
        await chat.decide(action["id"], "confirm")
        assert await chat.assigned("Fun Money") == Decimal("0.00")

    async def test_the_amount_it_already_is_proposes_nothing(self, chat, db_session):
        await chat.allow()
        await chat.ask(
            "make it 400",
            _tool("propose_set_assigned", {"envelope": "Groceries", "amount": 400}),
            _say("It already is."),
        )
        assert "already assigned" in _result(chat)["error"]
        assert (await db_session.execute(select(AIAction))).scalars().all() == []


class TestCoveringOverspending:
    CALL = _tool("propose_cover_overspending", {"envelope": "Dining Out"})

    async def test_the_amount_is_the_budgets_own_figure(self, chat):
        """Assigned 20, spent 65: it is 45 over, and the model was not asked."""
        await chat.allow()
        action = _action(await chat.ask("cover dining", self.CALL, _say("Proposed.")))
        assert (action["kind"], action["amount"]) == ("cover_overspending", "45.00")
        assert (action["from_name"], action["to_name"]) == ("Ready to Assign", "Dining Out")
        await chat.decide(action["id"], "confirm")
        assert await chat.assigned("Dining Out") == Decimal("65.00")

    async def test_it_can_come_from_another_envelope(self, chat):
        await chat.allow()
        action = _action(
            await chat.ask(
                "cover dining from fun",
                _tool(
                    "propose_cover_overspending",
                    {"envelope": "Dining Out", "from_envelope": "Fun Money"},
                ),
                _say("Proposed."),
            )
        )
        await chat.decide(action["id"], "confirm")
        assert await chat.assigned("Fun Money") == Decimal("55.00")
        assert await chat.assigned("Dining Out") == Decimal("65.00")

    async def test_an_envelope_that_is_not_over_has_nothing_to_cover(self, chat, db_session):
        await chat.allow()
        await chat.ask(
            "cover groceries",
            _tool("propose_cover_overspending", {"envelope": "Groceries"}),
            _say("It is not over."),
        )
        assert "not overspent" in _result(chat)["error"]
        assert (await db_session.execute(select(AIAction))).scalars().all() == []


class TestAppliedWithoutAsking:
    async def test_always_applies_at_once_and_says_so(self, chat):
        await chat.allow(move_money="always")
        action = _action(await chat.ask("move it", MOVE, _say("Done.")))
        assert (action["status"], action["auto"]) == ("applied", True)
        assert action["batch_id"]
        assert _result(chat)["status"] == "applied"
        assert await chat.assigned("Groceries") == Decimal("440.00")

    async def test_and_it_still_undoes_as_one_step(self, chat, api_client):
        await chat.allow(move_money="always")
        action = _action(await chat.ask("move it", MOVE, _say("Done.")))
        undo = await api_client.post(
            f"/api/v1/{chat.budget.id}/changes/batch/{action['batch_id']}/undo"
        )
        assert undo.status_code == 200, undo.text
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_one_kind_set_to_always_leaves_the_others_asking(self, chat):
        await chat.allow(move_money="always")
        action = _action(
            await chat.ask("make it 450", TestSettingAnAssignedAmount.CALL, _say("Proposed."))
        )
        assert action["status"] == "pending"
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_ask_once_asks_then_applies_for_the_rest_of_that_chat(self, chat):
        await chat.allow(move_money="ask_once")
        first = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        assert first["status"] == "pending"
        await chat.decide(first["id"], "confirm")
        second = _action(await chat.ask("again", MOVE, _say("Done.")))
        assert (second["status"], second["auto"]) == ("applied", True)
        assert await chat.assigned("Groceries") == Decimal("480.00")

    async def test_ask_once_is_per_chat(self, chat):
        await chat.allow(move_money="ask_once")
        first = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        await chat.decide(first["id"], "confirm")
        chat.cid = None  # a new conversation
        again = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        assert again["status"] == "pending"

    async def test_a_cancelled_proposal_does_not_count_as_having_been_asked(self, chat):
        await chat.allow(move_money="ask_once")
        first = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        await chat.decide(first["id"], "cancel")
        again = _action(await chat.ask("move it", MOVE, _say("Proposed.")))
        assert again["status"] == "pending"

    async def test_one_proposal_however_many_times_the_model_repeats_the_call(
        self, chat, db_session
    ):
        """The cheapest loop a small model falls into must not move it twice."""
        await chat.allow(move_money="always")
        events = await chat.ask("move it", MOVE, MOVE, _say("Done."))
        assert len([e for e in events if e[0] == "action"]) == 1
        assert await chat.assigned("Groceries") == Decimal("440.00")
        assert len((await db_session.execute(select(AIAction))).scalars().all()) == 1


class TestTheBudgetServiceOutsideARequest:
    def _requests_own(self, db_session, user):
        """What `dependencies.get_budget_service` hands a request, built the
        way FastAPI would."""
        from igab import dependencies as deps

        return deps.get_budget_service(
            deps.get_account_repo(db_session),
            deps.get_category_repo(db_session),
            deps.get_category_group_repo(db_session),
            deps.get_assignment_repo(db_session),
            deps.get_transaction_repo(db_session),
            deps.get_snapshot_repo(db_session),
            user,
            deps.get_budget_move_repo(db_session),
        )

    async def test_it_is_wired_exactly_like_the_requests_own(self, db_session, api_client):
        """Not a list of attributes kept by hand: whatever the request's
        service has, this one has. The chat's lookups once ran without the
        import anchor and read figures the grid does not show."""
        theirs = self._requests_own(db_session, api_client.test_user)
        ours = budget_service_for(db_session, api_client.test_user.id)
        wired = lambda service: {  # noqa: E731
            name: type(value) for name, value in vars(service).items() if value is not None
        }
        assert wired(ours) == wired(theirs)
        assert ours.changes.actor_user_id == theirs.changes.actor_user_id

    async def test_the_chats_lookups_use_the_same_one(self, db_session, api_client, chat):
        ctx = await build_tool_context(db_session, chat.budget.id, TODAY)
        assert ctx.budgets.anchor_repo is not None
        assert ctx.budgets.move_repo is not None


class TestTheMonthAChangeIsFor:
    async def test_a_month_written_the_way_the_tool_asks_is_that_month(self, chat):
        """It used to be read as "not a date" and replaced with today's."""
        await chat.allow()
        action = _action(
            await chat.ask(
                "move it in October",
                _tool(
                    "propose_move_money",
                    {
                        "from_envelope": "Fun Money",
                        "to_envelope": "Groceries",
                        "amount": 40,
                        "month": "2026-10",
                    },
                ),
                _say("Proposed."),
            )
        )
        assert action["month"] == "2026-10-01"

    async def test_a_month_it_cannot_read_proposes_nothing(self, chat, db_session):
        await chat.allow(move_money="always")
        await chat.ask(
            "move it last month",
            _tool(
                "propose_move_money",
                {
                    "from_envelope": "Fun Money",
                    "to_envelope": "Groceries",
                    "amount": 40,
                    "month": "last month",
                },
            ),
            _say("Which month?"),
        )
        assert _result(chat)["status"] == "not_proposed"
        assert "YYYY-MM" in _result(chat)["error"]
        assert (await db_session.execute(select(AIAction))).scalars().all() == []
        assert await chat.assigned("Groceries") == Decimal("400.00")

    async def test_a_lookup_reads_the_same_spelling(self, chat, db_session):
        """The month grid for "2026-08" is August's, not today's."""
        ctx = await build_tool_context(db_session, chat.budget.id, TODAY)
        ran = await executor.run(ctx, "get_budget_month", {"month": "2026-08"})
        assert ran.result["month"] == "2026-08-01"


CLAIM = _say("I've proposed moving $40.00 from Fun Money to Groceries. It is waiting for you.")


def _grounding(events: list[tuple[str, dict]]) -> dict:
    return next(data for name, data in events if name == "grounding")


class TestSayingItProposedWhenItDidNot:
    """Seen with a real model: it looked the envelopes up, called no tool, and
    wrote that a change was waiting for confirmation. No card, nothing
    waiting."""

    async def test_it_is_told_once_and_given_the_chance_to_do_it(self, chat):
        await chat.allow()
        events = await chat.ask("move it", CLAIM, MOVE, _say("Proposed."))
        assert _action(events)["status"] == "pending"
        assert _grounding(events)["unbacked_change"] is False
        # The claim was taken back before the real answer arrived.
        assert "retract" in [name for name, _ in events]
        nudge = chat.sent[1][-1]
        assert nudge["role"] == "user" and "did not call a tool" in nudge["content"]

    async def test_a_model_that_claims_it_again_is_flagged(self, chat, db_session):
        await chat.allow()
        events = await chat.ask("move it", CLAIM, CLAIM)
        assert _grounding(events)["unbacked_change"] is True
        assert len(chat.sent) == 2  # nudged once, not in a loop
        assert (await db_session.execute(select(AIAction))).scalars().all() == []

    async def test_with_nothing_allowed_it_is_told_to_take_it_back(self, chat):
        """There is no tool to send it back to, only the truth."""
        events = await chat.ask(
            "move it", CLAIM, _say("I can't change the budget. Move it on the budget page.")
        )
        assert _grounding(events)["unbacked_change"] is False
        nudge = chat.sent[1][-1]["content"]
        assert "you have no tool that can change this budget" in nudge
        assert "call the tool" not in nudge
        assert "retract" in [name for name, _ in events]

    async def test_with_nothing_allowed_a_repeated_claim_is_flagged(self, chat):
        events = await chat.ask("move it", CLAIM, CLAIM)
        assert _grounding(events)["unbacked_change"] is True
        assert len(chat.sent) == 2

    async def test_the_flag_is_kept_with_the_answer(self, chat, api_client):
        await chat.ask("move it", CLAIM, CLAIM)
        detail = (
            await api_client.get(f"/api/v1/{chat.budget.id}/ai/conversations/{chat.cid}")
        ).json()
        assert detail["messages"][-1]["grounding"]["unbacked_change"] is True

    async def test_an_answer_that_really_proposed_is_not_flagged(self, chat):
        await chat.allow()
        events = await chat.ask("move it", MOVE, CLAIM)
        assert _grounding(events)["unbacked_change"] is False

    async def test_saying_an_earlier_proposal_is_still_waiting_is_true(self, chat):
        await chat.allow()
        await chat.ask("move it", MOVE, _say("Proposed."))
        events = await chat.ask(
            "and?", _say("I've proposed it already. It is waiting for your confirmation.")
        )
        assert _grounding(events)["unbacked_change"] is False
        assert len(chat.sent) == 3  # no nudge on the second turn

    async def test_advice_is_not_a_claim(self, chat):
        events = await chat.ask("should I?", _say("You could move $40 from Fun Money."))
        assert _grounding(events)["unbacked_change"] is False


class TestAnUnaskedChangeThatBlowsUp:
    async def test_it_is_recorded_as_failed_and_the_turn_carries_on(self, chat, monkeypatch):
        """Anything at all going wrong mid-answer: the savepoint takes it
        back, the proposal says it failed, and the lookups after it still
        work on the same session."""
        from igab.services.budget_service import BudgetService

        async def boom(self, *args, **kwargs):
            raise RuntimeError("connection reset")

        await chat.allow(move_money="always")
        monkeypatch.setattr(BudgetService, "move_money", boom)
        events = await chat.ask(
            "move it", MOVE, _tool("list_categories", {}), _say("It could not be done.")
        )
        action = _action(events)
        assert (action["status"], action["error"]) == ("failed", "It could not be applied.")
        assert action["batch_id"] is None
        # The lookup after it ran, on a session that is still usable.
        assert "error" not in _result(chat)
        assert await chat.assigned("Groceries") == Decimal("400.00")
        assert "error" not in [name for name, _ in events]


class TestAProposalWhoseAnswerWasNeverStored:
    async def test_it_is_still_shown_under_the_nearest_answer(self, chat, db_session):
        """An applied change must not be the thing missing from the chat."""
        await chat.allow()
        await chat.ask("hello", _say("Hi."))
        db_session.add(
            AIAction(
                conversation_id=uuid.UUID(chat.cid),
                kind="move_money",
                params={
                    "from_category_id": None,
                    "from_name": "Ready to Assign",
                    "to_category_id": str(chat.categories["Groceries"].id),
                    "to_name": "Groceries",
                    "amount": "5.00",
                    "month": "2026-09-01",
                },
                status="applied",
                auto=True,
            )
        )
        await db_session.flush()
        shown = await chat.actions()
        assert [(a["status"], a["amount"]) for a in shown] == [("applied", 5.0)]


class TestTheStandingLineFollowsTheSettings:
    async def test_every_answer_says_how_much_it_may_do_right_now(self, chat):
        start = lambda events: dict(events)["start"]["trust"]  # noqa: E731
        assert start(await chat.ask("hi", _say("hello"))) == "none"
        await chat.allow()
        assert start(await chat.ask("hi", _say("hello"))) == "confirm"
        await chat.allow(cover_overspending="ask_once")
        assert start(await chat.ask("hi", _say("hello"))) == "unasked"


class TestRunningOutOfRoundsWhileProposing:
    async def test_the_closing_line_points_at_the_cards(self, chat):
        """Four rounds, a proposal in each: the fallback must not read as
        though what is on screen should not be trusted."""
        await chat.allow()
        calls = [
            _tool("propose_set_assigned", {"envelope": "Groceries", "amount": 410 + i})
            for i in range(4)
        ]
        events = await chat.ask("change things", *calls)
        answer = "".join(d["delta"] for name, d in events if name == "token")
        assert "each one waits for you to confirm or cancel" in answer
        assert "could not settle" not in answer
        assert len([e for e in events if e[0] == "action"]) >= 3
