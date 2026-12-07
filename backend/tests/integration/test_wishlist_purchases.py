"""How many are wanted, buying some of them, and pointing a purchase at the
register.

An item wants `quantity` of something at `price` each. Buying all of them
ends it; buying fewer splits a bought row off for those and leaves the rest
wanted. A purchase may point at a register transaction, and only points:
the transaction is never written, and when it goes the purchase stays.
"""

from datetime import date, timedelta

import pytest
from sqlalchemy import select

from igab.db.models import Transaction

from .factories import (
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_payee,
    create_transaction,
)

TODAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Camp mugs")
    body.setdefault("vendor", "Trailhead Outfitters")
    body.setdefault("price", "14")
    body.setdefault("quantity", 3)
    body.setdefault("cooling_days", 0)
    body.setdefault("client_today", TODAY.isoformat())
    if body["quantity"] is None:
        del body["quantity"]
    r = await api_client.post(_url(budget), json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _list(api_client, budget):
    r = await api_client.get(_url(budget), params={"today": TODAY.isoformat()})
    assert r.status_code == 200, r.text
    return r.json()


async def _bought(api_client, budget, item, **body):
    body.setdefault("on", TODAY.isoformat())
    body.setdefault("client_today", TODAY.isoformat())
    return await api_client.post(f"{_url(budget)}/{item['id']}/bought", json=body)


async def _undo(api_client, budget):
    r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
async def budget(api_client, db_session):
    """Hobbies holds $50 this month; the register has three Sapphire Visa
    charges near the 15th and one a month earlier."""
    budget = await create_budget(db_session, api_client.test_user)
    group = await create_category_group(db_session, budget, "Everyday")
    budget.hobbies = await create_category(db_session, budget, group, "Hobbies")
    checking = await create_account(db_session, budget, "Harborstone Checking")
    card = await create_account(db_session, budget, "Sapphire Visa")
    await create_transaction(db_session, budget, checking, "1000.00", MONTH)
    await create_budget_assignment(db_session, budget, budget.hobbies, MONTH, "50.00")
    trailhead = await create_payee(db_session, budget, "Trailhead Outfitters")
    grocer = await create_payee(db_session, budget, "Northwind Grocer")
    budget.mugs_charge = await create_transaction(
        db_session, budget, card, "-28.00", TODAY - timedelta(days=1), payee=trailhead
    )
    budget.other_trailhead = await create_transaction(
        db_session, budget, card, "-61.40", TODAY - timedelta(days=3), payee=trailhead
    )
    budget.groceries = await create_transaction(
        db_session, budget, card, "-28.00", TODAY - timedelta(days=2), payee=grocer
    )
    budget.last_month = await create_transaction(
        db_session,
        budget,
        card,
        "-28.00",
        TODAY - timedelta(days=30),
        payee=trailhead,
        memo="mugs, first try",
    )
    await db_session.flush()
    return budget


class TestHowMany:
    async def test_an_item_wants_one_unless_told(self, api_client, budget):
        made = await _add(api_client, budget, quantity=None)
        assert (made["quantity"], made["total_now"]) == (1, 14)

    async def test_the_total_is_served_and_the_price_stays_one(self, api_client, budget):
        made = await _add(api_client, budget)
        assert (made["price"], made["price_now"], made["quantity"], made["total_now"]) == (
            14,
            14,
            3,
            42,
        )

    async def test_none_wanted_is_refused(self, api_client, budget):
        r = await api_client.post(
            _url(budget),
            json={"name": "Camp mugs", "quantity": 0, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 422

    async def test_an_edit_changes_how_many(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"quantity": 5, "client_today": TODAY.isoformat()}
        )
        assert (r.json()["quantity"], r.json()["total_now"]) == (5, 70)

    async def test_wanted_altogether_counts_all_of_them(self, api_client, budget):
        await _add(api_client, budget)
        await _add(api_client, budget, name="Lantern", price="20", quantity=1)
        assert (await _list(api_client, budget))["figures"]["waiting"]["total"] == 62


class TestTheEnvelopeCoversAllOfThem:
    async def test_a_mark_needs_the_envelope_to_hold_every_one(self, api_client, budget):
        """Hobbies holds $50. One mug at the $14 mark fits; three ($42) fit;
        four ($56) do not, though each is at the mark."""
        made = await _add(
            api_client,
            budget,
            category_id=str(budget.hobbies.id),
            mark_kind="at_or_under",
            mark_value="14",
        )
        r = await api_client.post(
            f"{_url(budget)}/{made['id']}/prices",
            json={"price": "14", "seen_on": TODAY.isoformat(), "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 201, r.text
        [row] = (await _list(api_client, budget))["items"]
        assert row["mark"]["reached"] is True

        await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"quantity": 4, "client_today": TODAY.isoformat()}
        )
        [row] = (await _list(api_client, budget))["items"]
        assert row["mark"]["reached"] is False


class TestBuyingSome:
    async def test_buying_all_ends_the_item(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _bought(api_client, budget, made, paid="42")
        assert r.status_code == 200, r.text
        assert (r.json()["id"], r.json()["status"], r.json()["quantity"]) == (
            made["id"],
            "bought",
            3,
        )

    async def test_leaving_quantity_out_buys_all_of_them(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _bought(api_client, budget, made)
        assert (r.json()["status"], r.json()["quantity"], r.json()["bought_from_id"]) == (
            "bought",
            3,
            None,
        )

    async def test_buying_some_splits_off_a_bought_row(self, api_client, budget):
        made = await _add(api_client, budget, is_priority=True)
        r = await _bought(api_client, budget, made, quantity=2, paid="28")
        assert r.status_code == 200, r.text
        purchase = r.json()
        assert purchase["id"] != made["id"]
        assert (purchase["status"], purchase["quantity"], purchase["paid"]) == ("bought", 2, 28)
        assert purchase["bought_from_id"] == made["id"]
        assert purchase["is_priority"] is False

        rows = {i["id"]: i for i in (await _list(api_client, budget))["items"]}
        left = rows[made["id"]]
        # The rest stay wanted, still the priority, the cool-off untouched.
        assert (left["status"], left["quantity"], left["total_now"]) == ("wanted", 1, 14)
        assert left["is_priority"] is True
        assert left["cooling_until"] == made["cooling_until"]

    async def test_buying_the_rest_later_is_a_second_row(self, api_client, budget):
        made = await _add(api_client, budget)
        await _bought(api_client, budget, made, quantity=1)
        await _bought(api_client, budget, made, quantity=2)
        items = (await _list(api_client, budget))["items"]
        bought = sorted(i["quantity"] for i in items if i["status"] == "bought")
        assert bought == [1, 2]
        assert not [i for i in items if i["status"] == "wanted"]

    async def test_the_split_takes_the_last_price_seen(self, api_client, budget):
        """Added at $14, last seen at $12: the purchase of one reads $12, as
        a purchase of all three would. The split row has no readings of its
        own, so it used to read the $14 it was added at."""
        made = await _add(api_client, budget)
        r = await api_client.post(
            f"{_url(budget)}/{made['id']}/prices",
            json={"price": "12", "seen_on": TODAY.isoformat(), "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 201, r.text
        purchase = (await _bought(api_client, budget, made, quantity=1)).json()
        assert (purchase["price_now"], purchase["total_now"]) == (12, 12)

    async def test_more_than_are_wanted_is_refused(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _bought(api_client, budget, made, quantity=4)
        assert r.status_code == 409
        assert "Only 3 are still wanted" in r.text

    async def test_the_split_keeps_the_items_tags(self, api_client, budget):
        tag = (await api_client.post(f"{_url(budget)}/tags", json={"name": "Camping"})).json()
        made = await _add(api_client, budget, tag_ids=[tag["id"]])
        purchase = (await _bought(api_client, budget, made, quantity=1)).json()
        assert purchase["tag_ids"] == [tag["id"]]

    async def test_undo_takes_back_a_split_that_carried_tags(self, api_client, budget):
        """The split row copies the item's tags; ⌘Z must take those links
        back with the row, and leave the item's own."""
        tag = (await api_client.post(f"{_url(budget)}/tags", json={"name": "Camping"})).json()
        made = await _add(api_client, budget, tag_ids=[tag["id"]])
        await _bought(api_client, budget, made, quantity=1)
        await _undo(api_client, budget)
        items = (await _list(api_client, budget))["items"]
        assert [(i["id"], i["quantity"], i["tag_ids"]) for i in items] == [
            (made["id"], 3, [tag["id"]])
        ]

    async def test_undo_takes_the_partial_purchase_back_whole(self, api_client, budget):
        made = await _add(api_client, budget)
        await _bought(api_client, budget, made, quantity=2)
        await _undo(api_client, budget)
        items = (await _list(api_client, budget))["items"]
        assert [(i["id"], i["status"], i["quantity"]) for i in items] == [(made["id"], "wanted", 3)]


class TestTheRegisterLink:
    async def test_the_likeliest_spending_comes_first(self, api_client, budget):
        """Two mugs at $14 is $28: the Trailhead charge the day before beats
        the grocer's $28 (wrong payee) and Trailhead's $61.40 (wrong amount).
        The charge a month back is outside the week."""
        made = await _add(api_client, budget)
        r = await api_client.get(
            f"{_url(budget)}/{made['id']}/purchase-candidates",
            params={"on": TODAY.isoformat(), "quantity": 2},
        )
        assert r.status_code == 200, r.text
        ids = [c["id"] for c in r.json()]
        assert ids[0] == str(budget.mugs_charge.id)
        assert str(budget.last_month.id) not in ids
        assert set(ids) == {
            str(budget.mugs_charge.id),
            str(budget.groceries.id),
            str(budget.other_trailhead.id),
        }

    async def test_a_search_reaches_any_date(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.get(
            f"{_url(budget)}/{made['id']}/purchase-candidates",
            params={"on": TODAY.isoformat(), "q": "first try"},
        )
        assert [c["id"] for c in r.json()] == [str(budget.last_month.id)]

    async def test_a_linked_purchase_shows_the_transaction(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _bought(
            api_client, budget, made, quantity=2, transaction_id=str(budget.mugs_charge.id)
        )
        linked = r.json()["transaction"]
        assert linked["id"] == str(budget.mugs_charge.id)
        assert (linked["amount"], linked["payee"], linked["account"]) == (
            -28,
            "Trailhead Outfitters",
            "Sapphire Visa",
        )

    async def test_the_transaction_is_never_written(self, api_client, budget, db_session):
        made = await _add(api_client, budget)
        columns = select(
            Transaction.amount, Transaction.category_id, Transaction.memo, Transaction.updated_at
        ).where(Transaction.id == budget.mugs_charge.id)
        state = (await db_session.execute(columns)).one()
        await _bought(api_client, budget, made, transaction_id=str(budget.mugs_charge.id))
        assert (await db_session.execute(columns)).one() == state

    async def test_another_budgets_transaction_is_refused(self, api_client, budget, db_session):
        other = await create_budget(db_session, api_client.test_user)
        account = await create_account(db_session, other, "Cascade Point HYSA")
        theirs = await create_transaction(db_session, other, account, "-28.00", TODAY)
        await db_session.flush()
        made = await _add(api_client, budget)
        r = await _bought(api_client, budget, made, transaction_id=str(theirs.id))
        assert r.status_code == 404

    async def test_a_deleted_transaction_leaves_the_purchase_unlinked(
        self, api_client, budget, db_session
    ):
        made = await _add(api_client, budget)
        await _bought(api_client, budget, made, transaction_id=str(budget.mugs_charge.id))
        charge = (
            await db_session.execute(
                select(Transaction).where(Transaction.id == budget.mugs_charge.id)
            )
        ).scalar_one()
        charge.is_deleted = True
        await db_session.flush()
        [row] = (await _list(api_client, budget))["items"]
        assert (row["status"], row["transaction"]) == ("bought", None)


class TestWhatTheDialogOffers:
    async def test_paid_is_offered_for_how_many_were_bought(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.get(
            f"{_url(budget)}/{made['id']}/ending",
            params={"outcome": "bought", "on": TODAY.isoformat(), "quantity": 2},
        )
        assert r.status_code == 200, r.text
        assert r.json()["price_of_these"] == 28

    async def test_more_than_wanted_cannot_be_previewed(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.get(
            f"{_url(budget)}/{made['id']}/ending",
            params={"outcome": "bought", "on": TODAY.isoformat(), "quantity": 4},
        )
        assert r.status_code == 422

    async def test_suggestions_refuse_what_buying_would(self, api_client, budget):
        """The candidates used to clamp 4 of 3 down to 3 while the preview
        and the purchase refused it: three answers to one question."""
        made = await _add(api_client, budget)
        r = await api_client.get(
            f"{_url(budget)}/{made['id']}/purchase-candidates",
            params={"on": TODAY.isoformat(), "quantity": 4},
        )
        assert r.status_code == 422
        assert "Only 3 are still wanted" in r.text
