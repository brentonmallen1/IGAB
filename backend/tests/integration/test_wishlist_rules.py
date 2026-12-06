"""The envelope an item names, held to the budget's own rules.

An item only names the envelope it would come out of, read-only. Which
envelopes it may name is the server's rule (`IS_ASSIGNABLE`, the one the
pickers filter on), because the client filtering it was once the only thing
enforcing it: an API or MCP caller could name an income category or a card's
set-aside, and the list then read a card's money as able to pay for a tent.
"""

from datetime import date

from .factories import (
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_transaction,
)

TODAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Trailhead Outfitters tent")
    body.setdefault("price", "300")
    body.setdefault("client_today", TODAY.isoformat())
    return await api_client.post(_url(budget), json=body)


async def _items(api_client, budget):
    r = await api_client.get(_url(budget), params={"today": TODAY.isoformat()})
    return r.json()["items"]


async def _envelope(db_session, budget, name="Hobbies"):
    group = await create_category_group(db_session, budget, f"{name} group")
    return await create_category(db_session, budget, group, name)


class TestWhatAnItemMayName:
    async def test_an_ordinary_envelope(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        hobbies = await _envelope(db_session, budget)
        r = await _add(api_client, budget, category_id=str(hobbies.id))
        assert r.status_code == 201, r.text
        assert r.json()["envelope"]["name"] == "Hobbies"

    async def test_not_an_income_category(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        income = await create_category_group(db_session, budget, "Income", is_system=True)
        paycheque = await create_category(db_session, budget, income, "Paycheque")
        r = await _add(api_client, budget, category_id=str(paycheque.id))
        assert r.status_code == 409, r.text
        assert "not an envelope you budget into" in r.json()["detail"]

    async def test_not_an_archived_envelope(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        old = await _envelope(db_session, budget, "Old Fund")
        r = await api_client.post(
            f"/api/v1/{budget.id}/categories/archive",
            json={"category_ids": [str(old.id)], "month": MONTH.isoformat()},
        )
        assert r.status_code in (200, 204), r.text
        assert (await _add(api_client, budget, category_id=str(old.id))).status_code == 409

    async def test_not_another_budgets(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        other = await create_budget(db_session, api_client.test_user)
        theirs = await _envelope(db_session, other)
        assert (await _add(api_client, budget, category_id=str(theirs.id))).status_code == 404

    async def test_an_edit_is_held_to_the_same_rule(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        income = await create_category_group(db_session, budget, "Income", is_system=True)
        paycheque = await create_category(db_session, budget, income, "Paycheque")
        made = (await _add(api_client, budget)).json()
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"category_id": str(paycheque.id)}
        )
        assert r.status_code == 409


class TestAnEnvelopeDeletedUnderneath:
    async def test_the_item_reads_no_envelope_and_stays(self, db_session, api_client):
        """No block on deleting a category any more: the item simply reads
        "No envelope" and can be given another."""
        budget = await create_budget(db_session, api_client.test_user)
        hobbies = await _envelope(db_session, budget)
        made = (await _add(api_client, budget, category_id=str(hobbies.id))).json()
        r = await api_client.delete(
            f"/api/v1/categories/{hobbies.id}", params={"month": MONTH.isoformat()}
        )
        assert r.status_code in (200, 204), r.text
        [row] = await _items(api_client, budget)
        assert (row["id"], row["envelope"]) == (made["id"], None)

        other = await _envelope(db_session, budget, "Outdoors")
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"category_id": str(other.id)}
        )
        assert r.json()["envelope"]["name"] == "Outdoors"


class TestTheEnvelopeIsTheBudgetPagesFigure:
    async def test_available_is_what_the_budget_page_says(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        hobbies = await _envelope(db_session, budget)
        checking = await create_account(db_session, budget, "Harborstone Checking")
        await create_transaction(db_session, budget, checking, "1000.00", MONTH)
        await create_budget_assignment(db_session, budget, hobbies, MONTH, "420.00")
        await create_transaction(db_session, budget, checking, "-20.00", TODAY, category=hobbies)
        await db_session.flush()
        await _add(api_client, budget, category_id=str(hobbies.id))

        budget_page = (
            await api_client.get(f"/api/v1/{budget.id}/months/{MONTH.isoformat()}")
        ).json()
        row = next(
            r for r in budget_page["category_balances"] if r["category_id"] == str(hobbies.id)
        )
        [item] = await _items(api_client, budget)
        assert item["envelope"]["available"] == float(row["available"]) == 400

    async def test_overspent_reads_negative(self, db_session, api_client):
        budget = await create_budget(db_session, api_client.test_user)
        hobbies = await _envelope(db_session, budget)
        checking = await create_account(db_session, budget, "Harborstone Checking")
        await create_transaction(db_session, budget, checking, "-60.00", TODAY, category=hobbies)
        await db_session.flush()
        await _add(api_client, budget, category_id=str(hobbies.id))
        [item] = await _items(api_client, budget)
        assert item["envelope"]["available"] == -60
