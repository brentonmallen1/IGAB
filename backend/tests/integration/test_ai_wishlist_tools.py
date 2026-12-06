"""The wishlist as the chat sees it, and adding to it from a chat.

The lookups must return the wishlist page's own figures — they go through the
same `overview` — and adding a wish must go through the same `create`, wait
for a person like every other change, and undo as one step.
"""

import json
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.ai.tools import executor
from igab.ai.tools.context import build_tool_context
from igab.db.models import AIAction, CategoryTarget, WishlistItem

from .factories import (
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_liability,
    create_scheduled_transaction,
    create_transaction,
)
from .test_ai_actions_api import _action, _result, _say, _tool
from .test_ai_actions_api import chat as chat  # noqa: F401  (the fixture)

TODAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)


async def _wish(api_client, budget, **body):
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(f"/api/v1/{budget.id}/wishlist", json=body)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def budget(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    group = await create_category_group(db_session, budget, "Everyday")
    fun = await create_category(db_session, budget, group, "Fun Money")
    checking = await create_account(db_session, budget, "Harborstone Checking")
    await create_transaction(db_session, budget, checking, "500.00", MONTH)
    await create_budget_assignment(db_session, budget, fun, MONTH, "100.00")
    await db_session.flush()
    budget.fun = fun
    return budget


async def _run(db_session, budget, name: str, args: dict) -> dict:
    ctx = await build_tool_context(db_session, budget.id, TODAY)
    ran = await executor.run(ctx, name, args)
    assert ran.error is None, ran.error
    return ran.result


class TestWhyAWishIsWaiting:
    async def test_it_is_kept_and_served(self, api_client, budget):
        made = await _wish(
            api_client, budget, name="Standing desk", cost="350", wait_reason="  After the move.  "
        )
        assert made["wait_reason"] == "After the move."
        listed = (
            await api_client.get(f"/api/v1/{budget.id}/wishlist?today={TODAY.isoformat()}")
        ).json()
        assert listed["items"][0]["wait_reason"] == "After the move."

    async def test_a_wish_without_one_has_none(self, api_client, budget):
        assert (await _wish(api_client, budget, name="Kayak", cost="600"))["wait_reason"] is None

    async def test_it_can_be_changed_and_cleared(self, api_client, budget):
        made = await _wish(api_client, budget, name="Kayak", cost="600", wait_reason="Summer.")
        url = f"/api/v1/{budget.id}/wishlist/{made['id']}"
        changed = await api_client.patch(url, json={"wait_reason": "Next summer."})
        assert changed.json()["wait_reason"] == "Next summer."
        cleared = await api_client.patch(url, json={"wait_reason": "   "})
        assert cleared.json()["wait_reason"] is None

    async def test_an_edit_that_does_not_mention_it_leaves_it(self, api_client, budget):
        made = await _wish(api_client, budget, name="Kayak", cost="600", wait_reason="Summer.")
        url = f"/api/v1/{budget.id}/wishlist/{made['id']}"
        assert (await api_client.patch(url, json={"cost": "650"})).json()[
            "wait_reason"
        ] == "Summer."

    async def test_undoing_an_edit_puts_the_old_reason_back(self, api_client, budget):
        made = await _wish(api_client, budget, name="Kayak", cost="600", wait_reason="Summer.")
        url = f"/api/v1/{budget.id}/wishlist/{made['id']}"
        await api_client.patch(url, json={"wait_reason": "Never mind."})
        undo = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert undo.status_code == 200, undo.text
        listed = (await api_client.get(f"/api/v1/{budget.id}/wishlist")).json()
        assert listed["items"][0]["wait_reason"] == "Summer."

    async def test_it_has_a_length(self, api_client, budget):
        r = await api_client.post(
            f"/api/v1/{budget.id}/wishlist", json={"name": "Kayak", "wait_reason": "x" * 501}
        )
        assert r.status_code == 422


class TestListingWishes:
    async def test_it_is_the_wishlist_pages_own_figures(self, api_client, db_session, budget):
        await _wish(
            api_client,
            budget,
            name="Standing desk",
            cost="350",
            cooling_days=14,
            wait_reason="After the move.",
            funding={"mode": "existing", "category_id": str(budget.fun.id)},
        )
        page = (
            await api_client.get(f"/api/v1/{budget.id}/wishlist?today={TODAY.isoformat()}")
        ).json()["items"][0]
        told = (await _run(db_session, budget, "list_wishes", {}))["wishes"][0]
        assert told["name"] == "Standing desk"
        assert told["cost"] == page["cost"] == 350.0
        assert told["envelope"] == page["funding"]["category_name"] == "Fun Money"
        assert told["cooling_until"] == page["cooling_until"]
        assert told["wait_reason"] == "After the move."
        assert told["reach"]["state"] == page["reach"]["state"]
        assert told["reach"]["progress"] == page["reach"]["progress"]

    async def test_open_wishes_by_default_and_the_others_on_request(
        self, api_client, db_session, budget
    ):
        await _wish(api_client, budget, name="Kayak", cost="600")
        gone = await _wish(api_client, budget, name="Drone", cost="900")
        await api_client.patch(
            f"/api/v1/{budget.id}/wishlist/{gone['id']}",
            json={"status": "dropped", "client_today": TODAY.isoformat()},
        )
        assert [
            w["name"] for w in (await _run(db_session, budget, "list_wishes", {}))["wishes"]
        ] == ["Kayak"]
        dropped = await _run(db_session, budget, "list_wishes", {"status": "dropped"})
        assert [(w["name"], w["dropped_at"]) for w in dropped["wishes"]] == [
            ("Drone", TODAY.isoformat())
        ]
        assert (await _run(db_session, budget, "list_wishes", {"status": "done"}))["wishes"] == []

    async def test_a_search_narrows_by_name(self, api_client, db_session, budget):
        await _wish(api_client, budget, name="Kayak", cost="600")
        await _wish(api_client, budget, name="Standing desk", cost="350")
        found = await _run(db_session, budget, "list_wishes", {"search": "DESK"})
        assert (found["total_wishes"], found["wishes"][0]["name"]) == (1, "Standing desk")

    async def test_a_wish_that_has_cooled_off_does_not_say_it_is_cooling(
        self, api_client, db_session, budget
    ):
        await _wish(api_client, budget, name="Kayak", cost="600", cooling_days=0)
        assert (
            "cooling_until" not in (await _run(db_session, budget, "list_wishes", {}))["wishes"][0]
        )

    async def test_a_wishlist_switched_off_says_so(self, api_client, db_session, budget):
        await _wish(api_client, budget, name="Kayak", cost="600")
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        told = await _run(db_session, budget, "list_wishes", {})
        assert told["enabled"] is False and "switched off" in told["note"]


class TestWhatAPurchaseWouldDo:
    async def test_against_the_envelope_named(self, api_client, db_session, budget):
        await _wish(
            api_client,
            budget,
            name="Game",
            cost="70",
            cooling_days=0,
            funding={"mode": "existing", "category_id": str(budget.fun.id)},
        )
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 60, "envelope": "fun money"}
        )
        assert told["envelope"] == {
            "name": "Fun Money",
            "available": 100.0,
            "available_after": 40.0,
            "would_overspend": False,
        }
        assert told["month"] == "2026-09-01"
        assert told["open_wishes"][0] | {"cost": 0} == {
            "name": "Game",
            "cost": 0,
            "this_purchase_as_percent_of_cost": 86,
            "funded_from_the_same_envelope": True,
        }

    async def test_against_ready_to_assign_when_none_is(self, db_session, budget):
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60})
        # 500 in, 100 assigned.
        assert (told["ready_to_assign"], told["ready_to_assign_after"]) == (400.0, 340.0)
        assert told["would_go_negative"] is False and "short_by" not in told

    async def test_more_than_is_unassigned_says_by_how_much(self, db_session, budget):
        told = await _run(db_session, budget, "purchase_impact", {"amount": 450})
        assert told["would_go_negative"] is True
        assert told["short_by"] == 50.0

    @pytest.mark.parametrize("blank", ["", "   ", "Ready to Assign"])
    async def test_a_blank_envelope_is_none_named(self, db_session, budget, blank):
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60, "envelope": blank})
        assert told["ready_to_assign_after"] == 340.0

    async def test_same_envelope_is_by_identity_not_by_name(self, api_client, db_session, budget):
        """Two groups each with a "Fun Money". A wish funded from the other
        one does not draw on the money this purchase would."""
        other_group = await create_category_group(db_session, budget, "Sam")
        other = await create_category(db_session, budget, other_group, "Fun Money")
        await db_session.flush()
        await _wish(
            api_client,
            budget,
            name="Game",
            cost="70",
            funding={"mode": "existing", "category_id": str(other.id)},
        )
        told = await _run(
            db_session,
            budget,
            "purchase_impact",
            {"amount": 60, "envelope": "Everyday / Fun Money"},
        )
        assert "funded_from_the_same_envelope" not in told["open_wishes"][0]

    async def test_it_matches_the_month_lookup(self, db_session, budget):
        grid = await _run(db_session, budget, "get_budget_month", {})
        told = await _run(db_session, budget, "purchase_impact", {"amount": 1})
        assert told["ready_to_assign"] == grid["ready_to_assign"]

    async def test_a_purchase_that_would_overspend_says_by_how_much(self, db_session, budget):
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 130, "envelope": "Fun Money"}
        )
        assert told["envelope"]["would_overspend"] is True
        assert told["envelope"]["short_by"] == 30.0

    @pytest.mark.parametrize("said", ["Fun", "everyday fun", "my fun money envelope"])
    async def test_an_envelope_named_in_a_person_s_own_words(self, db_session, budget, said):
        """How it is said in a chat — by its group, by a word of its name.
        Taken when only one envelope fits, and the answer says which."""
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60, "envelope": said})
        assert told["envelope"]["name"] == "Fun Money"
        assert told["envelope_understood_as"] == "Everyday / Fun Money"

    async def test_by_whose_group_it_is_in(self, db_session, budget):
        """ "jane's fun" is Fun Money in Jane's group, not the other one."""
        mine = await create_category_group(db_session, budget, "Jane")
        await create_category(db_session, budget, mine, "Fun Money")
        await db_session.flush()
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 10, "envelope": "jane's fun"}
        )
        assert told["envelope_understood_as"] == "Jane / Fun Money"

    async def test_two_that_fit_is_an_error_not_a_guess(self, db_session, budget):
        other = await create_category_group(db_session, budget, "Sam")
        await create_category(db_session, budget, other, "Fun Money")
        await db_session.flush()
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60, "envelope": "fun"})
        assert "Everyday / Fun Money, Sam / Fun Money" in told["error"]

    async def test_one_nothing_fits_is_an_error(self, db_session, budget):
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 60, "envelope": "pet food"}
        )
        assert "no envelope called exactly" in told["error"]

    async def test_the_envelopes_that_could_pay_leave_out_money_with_a_job(
        self, db_session, budget
    ):
        """A savings target and a scheduled bill are not money to spend; an
        envelope that is free to is offered, with what it would keep."""
        group = await create_category_group(db_session, budget, "More")
        gadgets = await create_category(db_session, budget, group, "Electronics")
        # Neutral names, so only the target and the schedule keep them out.
        rainy = await create_category(db_session, budget, group, "Camera")
        power = await create_category(db_session, budget, group, "Utilities")
        for envelope in (gadgets, rainy, power):
            await create_budget_assignment(db_session, budget, envelope, MONTH, "100.00")
        db_session.add(
            CategoryTarget(
                category_id=rainy.id, target_type="savings_balance", target_amount=Decimal("1000")
            )
        )
        checking = await create_account(db_session, budget, "Cascade Point HYSA")
        await create_scheduled_transaction(
            db_session, budget, checking, "-80.00", "monthly", date(2026, 9, 20), category=power
        )
        await db_session.flush()
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60})
        offered = [r["envelope"] for r in told["could_pay"]]
        assert "More / Electronics" in offered
        assert "More / Camera" not in offered and "More / Utilities" not in offered
        row = next(r for r in told["could_pay"] if r["envelope"] == "More / Electronics")
        assert (row["available"], row["available_after"], row["covers_it"]) == (100.0, 40.0, True)

    async def test_a_card_s_or_a_debt_s_payment_is_never_offered(self, db_session, budget):
        """Read from the one linked rule (`category_filters.LINKED`), and said
        on the month lookup too."""
        group = await create_category_group(db_session, budget, "Payments")
        card = await create_account(db_session, budget, "Sapphire Visa")
        loan = await create_liability(db_session, budget, "Harborstone loan")
        card_env = await create_category(db_session, budget, group, "Sapphire Visa")
        loan_env = await create_category(db_session, budget, group, "Harborstone loan")
        card_env.linked_account_id = card.id
        loan_env.linked_liability_id = loan.id
        for envelope in (card_env, loan_env):
            await create_budget_assignment(db_session, budget, envelope, MONTH, "500.00")
        await db_session.flush()
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60})
        offered = [r["envelope"] for r in told["could_pay"]]
        assert not any(o.startswith("Payments /") for o in offered)
        grid = await _run(db_session, budget, "get_budget_month", {})
        rows = {
            r["category"]: r
            for g in grid["groups"]
            if g["group"] == "Payments"
            for r in g["categories"]
        }
        assert rows.get("Harborstone loan", {}).get("reserved_for") == "debt payment"

    async def test_one_with_a_job_can_still_be_named(self, db_session, budget):
        group = await create_category_group(db_session, budget, "More")
        rainy = await create_category(db_session, budget, group, "Emergency Fund")
        await create_budget_assignment(db_session, budget, rainy, MONTH, "300.00")
        db_session.add(
            CategoryTarget(
                category_id=rainy.id, target_type="savings_balance", target_amount=Decimal("1000")
            )
        )
        await db_session.flush()
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 60, "envelope": "Emergency Fund"}
        )
        assert told["envelope"]["available_after"] == 240.0

    async def test_a_split_from_their_own_when_it_falls_short(self, db_session, budget):
        """Fun Money has $100; the rest of $130 is offered from an envelope
        that can spare it, worked out."""
        group = await create_category_group(db_session, budget, "More")
        gadgets = await create_category(db_session, budget, group, "Electronics")
        await create_budget_assignment(db_session, budget, gadgets, MONTH, "200.00")
        await db_session.flush()
        told = await _run(
            db_session, budget, "purchase_impact", {"amount": 130, "envelope": "Fun Money"}
        )
        assert told["split"]["first"] == "Everyday / Fun Money"
        assert (told["split"]["takes_all_of_it"], told["split"]["rest"]) == (100.0, 30.0)
        assert told["split"]["rest_from"][0] == {
            "envelope": "More / Electronics",
            "available": 200.0,
            "available_after": 170.0,
        }

    @pytest.mark.parametrize("amount", [0, -5, "lots"])
    async def test_an_amount_that_is_not_one(self, db_session, budget, amount):
        assert "error" in await _run(db_session, budget, "purchase_impact", {"amount": amount})

    async def test_with_the_wishlist_off_it_still_answers_about_the_budget(
        self, api_client, db_session, budget
    ):
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        told = await _run(db_session, budget, "purchase_impact", {"amount": 60})
        assert told["ready_to_assign_after"] == 340.0
        assert told["open_wishes"] == [] and "switched off" in told["note"]


ADD = _tool(
    "propose_add_wish",
    {"name": "Standing desk", "cost": 350, "cooling_days": 14, "why": "See how the move goes."},
)


async def _wishes(db_session) -> list[WishlistItem]:
    rows = await db_session.execute(
        select(WishlistItem).where(WishlistItem.is_deleted == False)  # noqa: E712
    )
    return list(rows.scalars().all())


class TestAddingAWishFromAChat:
    async def test_it_waits_for_a_person_like_any_change(self, chat, db_session):
        await chat.allow()
        action = _action(await chat.ask("put the desk on my wishlist", ADD, _say("Proposed.")))
        assert (action["kind"], action["status"], action["to_name"]) == (
            "add_wish",
            "pending",
            "Standing desk",
        )
        assert (action["amount"], action["cooling_days"], action["note"]) == (
            "350.00",
            14,
            "See how the move goes.",
        )
        assert await _wishes(db_session) == []
        assert _result(chat)["proposed"] == (
            'add "Standing desk" (350.00) to the wishlist with a 14-day cooling-off'
        )

    async def test_confirming_adds_it_with_its_reason_and_cooling_off(self, chat, db_session):
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        # Confirmed five days after it was proposed.
        resp = await chat.decide(action["id"], "confirm", today="2026-09-20")
        assert resp.status_code == 200, resp.text
        (wish,) = await _wishes(db_session)
        assert (wish.name, wish.cost, wish.wait_reason) == (
            "Standing desk",
            Decimal("350.00"),
            "See how the move goes.",
        )
        # The cooling-off counts from the day it joined the list. A card
        # confirmed late must not produce a "14-day" wait with five gone.
        assert wish.added_on == date(2026, 9, 20)
        assert wish.cooling_until == date(2026, 10, 4)

    async def test_an_unasked_one_counts_from_the_day_it_was_asked_for(self, chat, db_session):
        await chat.allow(add_wish="always")
        await chat.ask("add it", ADD, _say("Added."))
        (wish,) = await _wishes(db_session)
        # The browser's date on the message that asked (the harness sends
        # 2026-09-15), not the server's clock.
        assert (wish.added_on, wish.cooling_until) == (date(2026, 9, 15), date(2026, 9, 29))

    async def test_it_undoes_as_one_step(self, chat, db_session, api_client):
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        batch = (await chat.decide(action["id"], "confirm")).json()["batch_id"]
        undo = await api_client.post(f"/api/v1/{chat.budget.id}/changes/batch/{batch}/undo")
        assert undo.status_code == 200, undo.text
        assert await _wishes(db_session) == []

    async def test_it_has_its_own_setting(self, chat):
        await chat.allow(add_wish="never")
        await chat.ask("hi", _say("hello"))
        assert "propose_add_wish" not in chat.offered[0]
        assert "propose_move_money" in chat.offered[0]

    async def test_always_adds_it_at_once(self, chat, db_session):
        await chat.allow(add_wish="always")
        action = _action(await chat.ask("add it", ADD, _say("Added.")))
        assert (action["status"], action["auto"]) == ("applied", True)
        assert [w.name for w in await _wishes(db_session)] == ["Standing desk"]

    async def test_it_keeps_the_link_discussed_and_a_description_from_the_chat(
        self, chat, db_session
    ):
        """The page they pasted is attached without the model naming it, and
        the description the model wrote from the conversation is its notes."""
        await chat.allow(add_wish="always")
        await chat.ask(
            "thinking about https://shop.example.com/desks/oak?colour=oak.",
            _say("Tell me more."),
        )
        described = _tool(
            "propose_add_wish",
            {
                "name": "Oak standing desk",
                "cost": 349,
                "description": "For the new office.\nWaiting until  the move is done.",
            },
        )
        action = _action(await chat.ask("ok, wishlist it", described, _say("Added.")))
        assert action["url"] == "https://shop.example.com/desks/oak?colour=oak"
        (wish,) = await _wishes(db_session)
        assert wish.url == "https://shop.example.com/desks/oak?colour=oak"
        assert wish.notes == "For the new office.\nWaiting until the move is done."

    async def test_the_card_keeps_them_when_reopened_and_after_confirming(self, chat, api_client):
        """Served the same everywhere a proposal is served, not only on the
        live stream: a reopened chat and the Confirm answer carry both."""
        await chat.allow()
        await chat.ask("thinking about https://shop.example.com/desks/oak", _say("ok"))
        described = _tool(
            "propose_add_wish",
            {"name": "Oak desk", "cost": 349, "description": "For the new office."},
        )
        action = _action(await chat.ask("wishlist it", described, _say("Proposed.")))
        opened = await api_client.get(f"/api/v1/{chat.budget.id}/ai/conversations/{chat.cid}")
        served = [a for m in opened.json()["messages"] for a in (m.get("actions") or [])]
        assert (served[0]["url"], served[0]["description"]) == (
            "https://shop.example.com/desks/oak",
            "For the new office.",
        )
        decided = (await chat.decide(action["id"], "confirm")).json()
        assert (decided["url"], decided["description"]) == (
            "https://shop.example.com/desks/oak",
            "For the new office.",
        )

    async def test_the_card_names_the_wish_it_became(self, chat, api_client, db_session):
        """So "See it in the wishlist" can open that wish. Nothing to name
        until it is confirmed; afterwards the Confirm answer and a reopened
        chat both carry it."""
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        assert action["wish_id"] is None
        decided = (await chat.decide(action["id"], "confirm")).json()
        (wish,) = await _wishes(db_session)
        assert decided["wish_id"] == str(wish.id)
        opened = await api_client.get(f"/api/v1/{chat.budget.id}/ai/conversations/{chat.cid}")
        (served,) = [a for m in opened.json()["messages"] for a in (m.get("actions") or [])]
        assert served["wish_id"] == str(wish.id)

    async def test_one_added_without_asking_names_its_wish_too(self, chat, db_session):
        await chat.allow(add_wish="always")
        action = _action(await chat.ask("add it", ADD, _say("Added.")))
        (wish,) = await _wishes(db_session)
        assert action["wish_id"] == str(wish.id)

    async def test_a_cancelled_one_names_no_wish(self, chat):
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        decided = (await chat.decide(action["id"], "cancel")).json()
        assert (decided["status"], decided["wish_id"]) == ("cancelled", None)

    async def test_no_link_discussed_no_link_kept(self, chat, db_session):
        await chat.allow(add_wish="always")
        await chat.ask("add it", ADD, _say("Added."))
        (wish,) = await _wishes(db_session)
        assert (wish.url, wish.notes) == (None, None)

    async def test_no_period_named_takes_the_households_usual(self, chat, db_session):
        await chat.allow()
        action = _action(
            await chat.ask(
                "add it", _tool("propose_add_wish", {"name": "Kayak", "cost": 600}), _say("ok")
            )
        )
        assert action["cooling_days"] is None
        await chat.decide(action["id"], "confirm")
        (wish,) = await _wishes(db_session)
        assert wish.wait_reason is None
        assert wish.cooling_until is not None  # the settings' default applied

    @pytest.mark.parametrize(
        ("args", "says"),
        [
            ({"name": "   ", "cost": 10}, "Name the thing"),
            ({"cost": 10}, "missing required argument"),
            ({"name": "Kayak", "cost": -5}, "more than zero"),
            ({"name": "Kayak", "cooling_days": 9999}, "between 0 and"),
            ({"name": "Kayak", "cooling_days": 14.5}, "whole number of days"),
            ({"name": "Kayak", "cooling_days": 10**400}, "whole number of days"),
            ({"name": "K" * 201}, "too long"),
            ({"name": "Kayak", "why": "x" * 501}, "under 500 characters"),
            ({"name": "Kayak", "cooling_days": "a while"}, "whole number of days"),
        ],
    )
    async def test_what_it_cannot_read_proposes_nothing(self, chat, db_session, args, says):
        await chat.allow(add_wish="always")
        await chat.ask("add it", _tool("propose_add_wish", args), _say("no"))
        assert says in json.dumps(_result(chat))
        assert await _wishes(db_session) == []
        assert (await db_session.execute(select(AIAction))).scalars().all() == []

    async def test_with_the_wishlist_off_it_proposes_nothing(self, chat, api_client, db_session):
        await chat.allow(add_wish="always")
        await api_client.put(
            f"/api/v1/{chat.budget.id}/guide/preferences", json={"wishlist": False}
        )
        await chat.ask("add it", ADD, _say("It is off."))
        assert "switched off" in _result(chat)["error"]
        assert await _wishes(db_session) == []

    async def test_a_wishlist_switched_off_after_the_proposal_refuses_the_confirm(
        self, chat, api_client, db_session
    ):
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        await api_client.put(
            f"/api/v1/{chat.budget.id}/guide/preferences", json={"wishlist": False}
        )
        resp = await chat.decide(action["id"], "confirm")
        assert resp.status_code == 400
        assert await _wishes(db_session) == []
