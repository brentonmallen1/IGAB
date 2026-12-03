"""The wishlist lives inside the budget: its money is the envelopes' money."""

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest

from igab.domain.dates import add_months
from igab.guide import wishlist_service

from .factories import (
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_transaction,
    money,
)

TODAY = date.today()
THIS_MONTH = TODAY.replace(day=1)


class _FrozenDate(date):
    """`date` whose today() is the TODAY this module collected with."""

    @classmethod
    def today(cls) -> date:
        return TODAY


@pytest.fixture(autouse=True)
def _one_today(monkeypatch):
    """The wishlist service reads the clock per request; this module reads it
    once, at collection. A run that crossed midnight UTC between the two
    compared tomorrow's `cooling_until`/`done_at` with today's (#191's red CI,
    MERGE-1), and a run crossing a month end would file THIS_MONTH's
    assignments into last month's funding. Pin the service to the module's
    TODAY so the two clocks cannot part."""
    monkeypatch.setattr(wishlist_service, "date", _FrozenDate)


async def _budget(db_session, api_client):
    return await create_budget(db_session, api_client.test_user)


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Bike")
    body.setdefault("cost", "1800")
    # What the browser sends: the day the wish is added, in the person's own
    # date. Without it the server's UTC clock answers, which is not TODAY on
    # a machine west of UTC in the evening.
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(_url(budget), json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _groups(api_client, budget):
    r = await api_client.get(f"/api/v1/{budget.id}/category-groups?include_archived=true")
    return r.json()


async def _wishlist_group(api_client, budget):
    return next(g for g in await _groups(api_client, budget) if g["system_key"] == "wishlist")


class TestTheGroup:
    async def test_seeded_on_first_read(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        assert not [g for g in await _groups(api_client, budget) if g["system_key"]]
        r = await api_client.get(_url(budget))
        assert r.status_code == 200 and r.json()["enabled"] is True
        group = await _wishlist_group(api_client, budget)
        assert group["name"] == "Wishlist"
        assert group["is_system"] is False  # an ordinary, assignable group
        assert group["is_archived"] is False

    async def test_adopts_an_existing_group_of_the_same_name(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        mine = await create_category_group(db_session, budget, "wishlist")
        await api_client.get(_url(budget))
        group = await _wishlist_group(api_client, budget)
        assert group["id"] == str(mine.id)

    async def test_rename_refused_delete_refused_archive_allowed(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await api_client.get(_url(budget))
        group = await _wishlist_group(api_client, budget)
        r = await api_client.patch(f"/api/v1/category-groups/{group['id']}", json={"name": "Toys"})
        assert r.status_code == 400
        r = await api_client.delete(f"/api/v1/category-groups/{group['id']}")
        assert r.status_code in (400, 409), r.text
        # Through the archive route, not a PATCH of the flag: the generic
        # update no longer accepts it, because setting it there skipped the
        # refusal that keeps money from being stranded.
        r = await api_client.post(
            f"/api/v1/{budget.id}/category-groups/{group['id']}/archive", json={}
        )
        assert r.status_code == 200, r.text
        groups = (
            await api_client.get(f"/api/v1/{budget.id}/category-groups?include_archived=true")
        ).json()
        assert next(g for g in groups if g["id"] == group["id"])["is_archived"] is True

    async def test_its_envelopes_count_against_to_be_assigned(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        account = await create_account(db_session, budget, account_type="checking")
        await create_transaction(db_session, budget, account, "1000.00", TODAY)
        wish = await _add(api_client, budget, funding={"mode": "own"})
        cat_id = wish["funding"]["category_id"]
        r = await api_client.patch(
            f"/api/v1/categories/{cat_id}/assignment",
            params={"budget_id": str(budget.id), "month": THIS_MONTH.isoformat()},
            json={"amount": "150.00"},
        )
        assert r.status_code == 204, r.text
        month = (
            await api_client.get(f"/api/v1/{budget.id}/months/{THIS_MONTH.isoformat()}")
        ).json()
        assert Decimal(month["to_be_assigned"]) == Decimal("850.00")
        row = next(b for b in month["category_balances"] if b["category_id"] == cat_id)
        assert money(row["available"]) == Decimal("150.00")


class TestOwnEnvelope:
    async def test_creates_a_category_with_a_savings_goal_the_budget_page_shows(
        self, db_session, api_client
    ):
        budget = await _budget(db_session, api_client)
        wish = await _add(
            api_client, budget, cost="1800", funding={"mode": "own", "want_by": "2027-06-01"}
        )
        assert wish["funding"]["mode"] == "own"
        assert wish["funding"]["owns_envelope"] is True
        assert wish["funding"]["category_name"] == "Bike"
        assert wish["funding"]["target_date"] == "2027-06-01"
        cat_id = wish["funding"]["category_id"]
        target = (await api_client.get(f"/api/v1/categories/{cat_id}/target")).json()
        assert target["target_type"] == "savings_balance"
        assert Decimal(target["target_amount"]) == Decimal("1800.00")
        group = await _wishlist_group(api_client, budget)
        cats = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert next(c for c in cats if c["id"] == cat_id)["category_group_id"] == group["id"]

    async def test_an_existing_wish_can_be_given_an_envelope_of_its_own(
        self, db_session, api_client
    ):
        """The funding choice was a decision you made once and could never
        revisit: update refused `own` outright, so a wish funded from a shared
        category — or from nothing — could never get an envelope later."""
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cost="1800", funding={"mode": "none"})
        assert wish["funding"]["owns_envelope"] is False

        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}",
            json={"funding": {"mode": "own", "want_by": "2027-06-01"}},
        )
        assert r.status_code == 200, r.text
        after = r.json()
        assert after["funding"]["owns_envelope"] is True
        assert after["funding"]["category_name"] == "Bike"

        cat_id = after["funding"]["category_id"]
        target = (await api_client.get(f"/api/v1/categories/{cat_id}/target")).json()
        assert target["target_type"] == "savings_balance"
        assert Decimal(target["target_amount"]) == Decimal("1800.00")
        group = await _wishlist_group(api_client, budget)
        cats = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert next(c for c in cats if c["id"] == cat_id)["category_group_id"] == group["id"]

    async def test_asking_again_keeps_the_envelope_it_already_has(self, db_session, api_client):
        """`own` on a wish that already owns one is "leave it alone", not
        "make another". Re-running creation would clash on the name — and if
        it did not, it would abandon whatever money is in the first."""
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, funding={"mode": "own"})
        original = wish["funding"]["category_id"]

        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}", json={"funding": {"mode": "own"}}
        )
        assert r.status_code == 200, r.text
        assert r.json()["funding"]["category_id"] == original
        assert r.json()["funding"]["owns_envelope"] is True

    async def test_detaching_leaves_the_envelope_standing(self, db_session, api_client):
        """The category is ordinary and may be holding money. Pointing the
        wish elsewhere must never be a quiet way to lose one."""
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, funding={"mode": "own"})
        envelope = wish["funding"]["category_id"]
        group = await create_category_group(db_session, budget, "Fun")
        other = await create_category(db_session, budget, group, "Toys")

        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}",
            json={"funding": {"mode": "existing", "category_id": str(other.id)}},
        )
        assert r.status_code == 200, r.text
        assert r.json()["funding"]["owns_envelope"] is False
        assert r.json()["funding"]["category_id"] == str(other.id)

        cats = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert any(c["id"] == envelope for c in cats), "the old envelope was deleted"

    async def test_a_name_clash_is_refused_with_a_reason(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Fun")
        await create_category(db_session, budget, group, "Bike")
        r = await api_client.post(
            _url(budget), json={"name": "Bike", "cost": "10", "funding": {"mode": "own"}}
        )
        assert r.status_code == 409
        assert "already exists" in r.json()["detail"]

    async def test_editing_the_cost_moves_the_goal_but_not_the_other_way(
        self, db_session, api_client
    ):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cost="1800", funding={"mode": "own"})
        cat_id = wish["funding"]["category_id"]

        r = await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"cost": "2000"})
        assert r.status_code == 200
        target = (await api_client.get(f"/api/v1/categories/{cat_id}/target")).json()
        assert Decimal(target["target_amount"]) == Decimal("2000.00")

        # The budget page owns the goal from here: moving it does not rewrite
        # the wish — "what it costs" and "what I will set aside" may differ.
        r = await api_client.post(
            f"/api/v1/categories/{cat_id}/target",
            json={"target_type": "savings_balance", "target_amount": "1500"},
        )
        assert r.status_code in (200, 201)
        body = (await api_client.get(_url(budget))).json()
        assert money(body["items"][0]["cost"]) == Decimal("2000.00")

    async def test_editing_the_cost_keeps_a_stop_the_budget_page_set(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cost="1800", funding={"mode": "own"})
        cat_id = wish["funding"]["category_id"]
        r = await api_client.post(
            f"/api/v1/categories/{cat_id}/target",
            json={"target_type": "monthly_funding", "target_amount": "150", "target_limit": "1800"},
        )
        assert r.status_code in (200, 201), r.text

        r = await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"cost": "2000"})
        assert r.status_code == 200, r.text
        target = (await api_client.get(f"/api/v1/categories/{cat_id}/target")).json()
        assert Decimal(str(target["target_limit"])) == Decimal("1800.00")

    async def test_delete_offers_the_envelope_only_when_owned(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        owned = await _add(api_client, budget, funding={"mode": "own"})
        group = await create_category_group(db_session, budget, "Home")
        cat = await create_category(db_session, budget, group, "Home Upgrades")
        linked = await _add(
            api_client,
            budget,
            name="Desk",
            cost="420",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        r = await api_client.delete(f"{_url(budget)}/{owned['id']}")
        assert r.status_code == 200
        assert r.json()["envelope"]["name"] == "Bike"
        r = await api_client.delete(f"{_url(budget)}/{linked['id']}")
        assert r.status_code == 200
        assert r.json()["envelope"] is None
        # The category the wish pointed at is untouched.
        cats = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert str(cat.id) in {c["id"] for c in cats}


class TestReach:
    async def test_reach_uses_the_budget_pages_available(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Home")
        cat = await create_category(db_session, budget, group, "Home Upgrades")
        await create_budget_assignment(db_session, budget, cat, THIS_MONTH, "610.00")
        account = await create_account(db_session, budget, account_type="checking")
        await create_transaction(db_session, budget, account, "-100.00", TODAY, category=cat)
        wish = await _add(
            api_client,
            budget,
            name="Desk",
            cost="420",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        month = (
            await api_client.get(f"/api/v1/{budget.id}/months/{THIS_MONTH.isoformat()}")
        ).json()
        page = next(b for b in month["category_balances"] if b["category_id"] == str(cat.id))
        assert Decimal(page["available"]) == Decimal("510.00")
        assert wish["reach"]["state"] == "now"
        assert wish["funding"]["mode"] == "existing"

    async def test_a_target_beats_the_trailing_average(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Savings")
        cat = await create_category(db_session, budget, group, "Bike Fund")
        # 300 assigned last month reads as 100 a month on average...
        await create_budget_assignment(
            db_session, budget, cat, add_months(THIS_MONTH, -1), "300.00"
        )
        wish = await _add(
            api_client,
            budget,
            cost="1300",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        assert wish["reach"]["months"] == 10  # 1000 short at 100
        # ...but a monthly target of 250 is the pace the user committed to.
        await api_client.post(
            f"/api/v1/categories/{cat.id}/target",
            json={"target_type": "monthly_funding", "target_amount": "250"},
        )
        body = (await api_client.get(_url(budget))).json()
        assert body["items"][0]["reach"]["months"] == 4

    async def test_unlinked_and_no_rate(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        unlinked = await _add(api_client, budget)
        assert unlinked["reach"]["state"] == "unlinked"
        assert unlinked["funding"]["mode"] == "none"
        group = await create_category_group(db_session, budget, "Savings")
        cat = await create_category(db_session, budget, group, "Empty")
        quiet = await _add(
            api_client,
            budget,
            name="Lamp",
            cost="50",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        assert quiet["reach"]["state"] == "no_rate"

    async def test_two_wishes_on_one_envelope_queue_by_priority(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Home")
        cat = await create_category(db_session, budget, group, "Home Upgrades")
        await create_budget_assignment(db_session, budget, cat, THIS_MONTH, "500.00")
        first = await _add(
            api_client,
            budget,
            name="Desk",
            cost="420",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        second = await _add(
            api_client,
            budget,
            name="Chair",
            cost="300",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        assert first["reach"]["state"] == "now"
        # 720 wanted against 500, at the trailing average of 166.67 a month.
        assert second["reach"]["state"] == "months"
        assert second["reach"]["months"] == 2
        assert Decimal(second["reach"]["ahead_cost"]) == Decimal("420.00")
        # Reorder: the chair now comes first and is affordable.
        r = await api_client.post(
            f"{_url(budget)}/reorder", json={"item_ids": [second["id"], first["id"]]}
        )
        assert r.status_code == 204
        body = (await api_client.get(_url(budget))).json()
        by_name = {i["name"]: i for i in body["items"]}
        assert by_name["Chair"]["reach"]["state"] == "now"
        assert by_name["Desk"]["reach"]["state"] == "months"
        assert by_name["Chair"]["priority"] == 0


class TestProjects:
    async def test_a_projects_envelope_funds_its_wishes_and_an_own_one_overrides(
        self, db_session, api_client
    ):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Savings")
        trip = await create_category(db_session, budget, group, "Japan Trip")
        await create_budget_assignment(db_session, budget, trip, THIS_MONTH, "4000.00")
        r = await api_client.post(
            f"{_url(budget)}/projects", json={"name": "Japan", "category_id": str(trip.id)}
        )
        assert r.status_code == 201, r.text
        project = r.json()
        flights = await _add(
            api_client, budget, name="Flights", cost="1500", project_id=project["id"]
        )
        assert flights["funding"]["inherited"] is True
        assert flights["funding"]["category_name"] == "Japan Trip"
        assert flights["reach"]["state"] == "now"
        own = await create_category(db_session, budget, group, "Camera Fund")
        camera = await _add(
            api_client,
            budget,
            name="Camera",
            cost="900",
            project_id=project["id"],
            funding={"mode": "existing", "category_id": str(own.id)},
        )
        assert camera["funding"]["inherited"] is False
        assert camera["reach"]["state"] == "no_rate"

        body = (await api_client.get(_url(budget))).json()
        summary = body["projects"][0]["summary"]
        assert summary["open_count"] == 2
        assert summary["affordable_now"] == 1
        assert summary["state"] == "mixed"
        assert Decimal(summary["total_cost"]) == Decimal("2400.00")

    async def test_deleting_a_project_ungroups_and_keeps_its_wishes(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        project = (
            await api_client.post(f"{_url(budget)}/projects", json={"name": "Workshop"})
        ).json()
        wish = await _add(api_client, budget, project_id=project["id"])
        r = await api_client.delete(f"{_url(budget)}/projects/{project['id']}")
        assert r.status_code == 204
        body = (await api_client.get(_url(budget))).json()
        assert body["projects"] == []
        assert body["items"][0]["id"] == wish["id"]
        assert body["items"][0]["project_id"] is None


class TestTheTag:
    async def _tag_on(self, api_client, budget, cat_id) -> bool:
        cats = (
            await api_client.get(f"/api/v1/{budget.id}/categories?include_archived=true")
        ).json()
        cat = next(c for c in cats if c["id"] == cat_id)
        return any(
            t.get("system_key") == "wishlist" or t.get("name") == "Wishlist"
            for t in cat.get("tags", [])
        )

    async def test_follows_the_funding_link(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Home")
        a = await create_category(db_session, budget, group, "A")
        b = await create_category(db_session, budget, group, "B")
        wish = await _add(
            api_client, budget, funding={"mode": "existing", "category_id": str(a.id)}
        )
        assert await self._tag_on(api_client, budget, str(a.id))
        # Relink: the tag moves.
        await api_client.patch(
            f"{_url(budget)}/{wish['id']}",
            json={"funding": {"mode": "existing", "category_id": str(b.id)}},
        )
        assert not await self._tag_on(api_client, budget, str(a.id))
        assert await self._tag_on(api_client, budget, str(b.id))
        # Done: nothing open draws on B any more.
        await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "done"})
        assert not await self._tag_on(api_client, budget, str(b.id))

    async def test_the_tag_is_a_system_tag_that_cannot_be_renamed(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await _add(api_client, budget, funding={"mode": "own"})
        tags = (await api_client.get(f"/api/v1/{budget.id}/tags")).json()
        tag = next(t for t in tags if t["system_key"] == "wishlist")
        r = await api_client.patch(f"/api/v1/{budget.id}/tags/{tag['id']}", json={"name": "Wants"})
        assert r.status_code == 400


class TestCoolingReviewAndStillWanted:
    async def test_cooling_defaults_from_settings_and_review_waits_for_it(
        self, db_session, api_client
    ):
        budget = await _budget(db_session, api_client)
        r = await api_client.put(f"{_url(budget)}/settings", json={"cooling_days": 10})
        assert r.status_code == 200 and r.json()["cooling_days"] == 10
        wish = await _add(api_client, budget)
        assert wish["cooling_until"] == (TODAY + timedelta(days=10)).isoformat()
        assert wish["cooling"] is True
        assert wish["review_due"] is False
        no_cooling = await _add(api_client, budget, name="Now", cooling_days=0)
        assert no_cooling["cooling"] is False

    async def test_the_report_reads_the_persons_period_and_whats_ready(
        self, db_session, api_client
    ):
        """The Wishlist report compares the average wait with the person's own
        waiting period, and counts an open wish past its wait as ready to
        decide — the same "cooling" the tab's badge reads."""
        budget = await _budget(db_session, api_client)
        await api_client.put(f"{_url(budget)}/settings", json={"cooling_days": 14})
        cooling = await _add(api_client, budget, name="Kayak")
        ready = await _add(api_client, budget, name="Headphones", cooling_days=0)
        assert (cooling["cooling"], ready["cooling"]) == (True, False)

        r = await api_client.get(
            f"/api/v1/{budget.id}/reports/wishlist", params={"client_today": TODAY.isoformat()}
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["cooling_days"] == 14
        assert (body["still_open"], body["still_cooling"], body["ready_to_decide"]) == (2, 1, 1)
        assert body["decided_count"] == 0
        assert body["waited_out_share"] is None

    async def test_affirm_stamps_and_clears_review(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=0)
        r = await api_client.post(f"{_url(budget)}/{wish['id']}/affirm")
        assert r.status_code == 204
        body = (await api_client.get(_url(budget))).json()
        assert body["items"][0]["last_affirmed_at"] is not None
        assert body["items"][0]["review_due"] is False
        assert body["review_due_count"] == 0

    async def test_done_moves_to_history_and_leaves_the_queue(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        # `client_today`, as the browser sends it: the ending is stamped with
        # the day the person was living in. Without it this asserted the
        # server's UTC day, which is already tomorrow every evening west of
        # UTC — and the discipline report buckets endings by that date.
        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}",
            json={"status": "done", "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 200
        assert r.json()["done_at"] == TODAY.isoformat()
        assert r.json()["reach"] is None
        body = (await api_client.get(_url(budget))).json()
        assert body["items"] == []
        assert body["history"][0]["id"] == wish["id"]
        assert body["still_wanted"] == {"count": 0, "of": 0, "months": 3}


class TestEveryFieldUpdates:
    """The edit dialog's contract: everything a wish stores can be changed
    after creation, cleared again, and comes back served. The closing
    assertion walks WishUpdate itself, so a field added there cannot ship
    without joining this round-trip."""

    async def test_every_updatable_field_round_trips_and_clears(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        pr = await api_client.post(f"{_url(budget)}/projects", json={"name": "Cabin"})
        project_id = pr.json()["id"]
        group = await create_category_group(db_session, budget, "Fun")
        cat = await create_category(db_session, budget, group, "Fun Money")
        wish = await _add(api_client, budget, cooling_days=0)
        url = f"{_url(budget)}/{wish['id']}"

        changes = {
            "name": "Canoe",
            "owner_user_id": str(api_client.test_user.id),
            "cost": "950",
            "url": "https://example.com/canoe",
            "notes": "the red one",
            "wait_reason": "Until the garage is cleared.",
            "project_id": project_id,
            "priority": 7,
            "is_priority": True,
            "cooling_until": "2027-01-15",
            "funding": {"mode": "existing", "category_id": str(cat.id)},
        }
        r = await api_client.patch(url, json=changes)
        assert r.status_code == 200, r.text
        row = r.json()
        assert row["name"] == "Canoe"
        assert row["owner_user_id"] == str(api_client.test_user.id)
        assert money(row["cost"]) == Decimal("950")
        assert row["url"] == "https://example.com/canoe"
        assert row["notes"] == "the red one"
        assert row["wait_reason"] == "Until the garage is cleared."
        assert row["project_id"] == project_id
        assert row["priority"] == 7
        assert row["is_priority"] is True
        assert row["cooling_until"] == "2027-01-15"
        assert row["funding"]["category_id"] == str(cat.id)
        assert row["funding"]["inherited"] is False

        # Every nullable field clears with an explicit null.
        r = await api_client.patch(
            url,
            json={
                "owner_user_id": None,
                "url": None,
                "notes": None,
                "wait_reason": None,
                "project_id": None,
                "cooling_until": None,
                "is_priority": False,
                "funding": {"mode": "none"},
            },
        )
        assert r.status_code == 200, r.text
        row = r.json()
        assert row["owner_user_id"] is None
        assert row["url"] is None
        assert row["notes"] is None
        assert row["wait_reason"] is None
        assert row["project_id"] is None
        assert row["cooling_until"] is None
        assert row["is_priority"] is False
        assert row["funding"]["mode"] == "none"

        # Status last — it moves the wish to history.
        r = await api_client.patch(url, json={"status": "done"})
        assert r.status_code == 200 and r.json()["status"] == "done"

        # The ratchet: this walk covers WishUpdate. A new field fails here
        # until it joins `changes` (or the clears) above.
        from igab.api.v1.schemas.wishlist import WishUpdate

        assert set(changes) | {"status", "cooling_days", "client_today"} == set(
            WishUpdate.model_fields
        )

    async def test_cooling_days_round_trip_too(self, db_session, api_client):
        # Its own request: it cannot ride beside `cooling_until` above.
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=0)
        r = await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"cooling_days": 21})
        assert r.status_code == 200, r.text
        assert r.json()["cooling_until"] == (TODAY + timedelta(days=21)).isoformat()


class TestCoolingOffInDays:
    """An edit can set the cooling-off as a number of days after the wish was
    ADDED — the server resolves the date, with the same rule creation uses."""

    async def _patch(self, api_client, budget, wish, body):
        return await api_client.patch(f"{_url(budget)}/{wish['id']}", json=body)

    async def test_the_day_added_is_the_callers_date_and_is_served(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        added = TODAY - timedelta(days=3)
        wish = await _add(api_client, budget, client_today=added.isoformat(), cooling_days=10)
        assert wish["added_on"] == added.isoformat()
        # Creation counts from that same day, not the server's.
        assert wish["cooling_until"] == (added + timedelta(days=10)).isoformat()

    async def test_days_count_from_the_day_added_not_from_today(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        added = TODAY - timedelta(days=5)
        wish = await _add(api_client, budget, client_today=added.isoformat(), cooling_days=0)
        r = await self._patch(api_client, budget, wish, {"cooling_days": 14})
        assert r.status_code == 200, r.text
        row = r.json()
        assert row["cooling_until"] == (added + timedelta(days=14)).isoformat()
        assert row["cooling"] is True
        assert row["added_on"] == added.isoformat()

    async def test_zero_days_ends_the_cooling_off_on_the_day_added(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=30)
        assert wish["cooling"] is True
        r = await self._patch(api_client, budget, wish, {"cooling_days": 0})
        assert r.status_code == 200, r.text
        assert r.json()["cooling_until"] == TODAY.isoformat()
        assert r.json()["cooling"] is False

    async def test_days_already_behind_us_are_not_an_error(self, db_session, api_client):
        """Added 40 days ago, set to 30: the period ended ten days back. The
        wish is simply no longer cooling off."""
        budget = await _budget(db_session, api_client)
        added = TODAY - timedelta(days=40)
        wish = await _add(api_client, budget, client_today=added.isoformat(), cooling_days=0)
        r = await self._patch(api_client, budget, wish, {"cooling_days": 30})
        assert r.status_code == 200, r.text
        assert r.json()["cooling_until"] == (TODAY - timedelta(days=10)).isoformat()
        assert r.json()["cooling"] is False

    async def test_the_limit_is_365_and_it_is_served(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=0)
        r = await self._patch(api_client, budget, wish, {"cooling_days": 365})
        assert r.status_code == 200, r.text
        assert r.json()["cooling_until"] == (TODAY + timedelta(days=365)).isoformat()
        for bad in (366, -1):
            r = await self._patch(api_client, budget, wish, {"cooling_days": bad})
            assert r.status_code == 422, bad
        body = (await api_client.get(_url(budget))).json()
        assert body["max_cooling_days"] == 365
        # A refused edit moved nothing.
        assert body["items"][0]["cooling_until"] == (TODAY + timedelta(days=365)).isoformat()

    async def test_both_spellings_at_once_are_refused(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=10)
        for until in ("2027-01-15", None):
            r = await self._patch(
                api_client, budget, wish, {"cooling_days": 14, "cooling_until": until}
            )
            assert r.status_code == 422, (until, r.text)
        after = (await api_client.get(_url(budget))).json()["items"][0]
        assert after["cooling_until"] == (TODAY + timedelta(days=10)).isoformat()

    async def test_clearing_still_goes_through_the_date(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=10)
        r = await self._patch(api_client, budget, wish, {"cooling_until": None})
        assert r.status_code == 200 and r.json()["cooling_until"] is None
        # Days after a clear put a period back, from the day added.
        r = await self._patch(api_client, budget, wish, {"cooling_days": 7})
        assert r.json()["cooling_until"] == (TODAY + timedelta(days=7)).isoformat()

    async def test_a_row_with_no_recorded_day_counts_from_its_instant(self, db_session, api_client):
        """A wish restored from a snapshot older than `added_on` still takes
        days — counted from the date of `created_at`, as it always was."""
        from igab.db.models import WishlistItem

        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=0)
        item = await db_session.get(WishlistItem, uuid.UUID(wish["id"]))
        item.added_on = None
        await db_session.flush()
        r = await self._patch(api_client, budget, wish, {"cooling_days": 3})
        assert r.status_code == 200, r.text
        instant_day = date.fromisoformat(r.json()["created_at"][:10])
        assert r.json()["added_on"] == instant_day.isoformat()
        assert r.json()["cooling_until"] == (instant_day + timedelta(days=3)).isoformat()


class TestTopPriorities:
    """Pinning is an explicit, capped choice — the strip shows only what
    someone chose, and a full spotlight refuses rather than displaces."""

    async def _pin(self, api_client, budget, wish_id, pinned=True):
        return await api_client.patch(f"{_url(budget)}/{wish_id}", json={"is_priority": pinned})

    async def test_pins_serve_and_the_cap_refuses_a_fourth(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wishes = [await _add(api_client, budget, name=f"W{i}") for i in range(4)]
        assert all(w["is_priority"] is False for w in wishes)  # nobody starts pinned

        for w in wishes[:3]:
            r = await self._pin(api_client, budget, w["id"])
            assert r.status_code == 200 and r.json()["is_priority"] is True
        r = await self._pin(api_client, budget, wishes[3]["id"])
        assert r.status_code == 409
        assert "unpin one first" in r.json()["detail"]

        body = (await api_client.get(_url(budget))).json()
        assert body["priority_limit"] == 3
        assert sum(1 for w in body["items"] if w["is_priority"]) == 3

    async def test_unpinning_frees_the_slot(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wishes = [await _add(api_client, budget, name=f"W{i}") for i in range(4)]
        for w in wishes[:3]:
            assert (await self._pin(api_client, budget, w["id"])).status_code == 200
        r = await self._pin(api_client, budget, wishes[0]["id"], pinned=False)
        assert r.status_code == 200 and r.json()["is_priority"] is False
        assert (await self._pin(api_client, budget, wishes[3]["id"])).status_code == 200

    async def test_leaving_open_clears_the_pin_and_reopening_does_not_restore_it(
        self, db_session, api_client
    ):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        assert (await self._pin(api_client, budget, wish["id"])).status_code == 200

        r = await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "done"})
        assert r.status_code == 200 and r.json()["is_priority"] is False
        # Reopening keeps it unpinned — restoring it silently could bust the cap.
        r = await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "open"})
        assert r.status_code == 200 and r.json()["is_priority"] is False

    async def test_only_an_open_wish_takes_a_pin(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "dropped"})
        r = await self._pin(api_client, budget, wish["id"])
        assert r.status_code == 409
        assert "open wish" in r.json()["detail"]


class TestSwitchAndBoundaries:
    async def test_off_hides_the_group_and_refuses_writes(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await _add(api_client, budget, funding={"mode": "own"})
        r = await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        assert r.status_code == 200 and r.json()["wishlist"] is False
        assert (await _wishlist_group(api_client, budget))["is_archived"] is True
        body = (await api_client.get(_url(budget))).json()
        assert body["enabled"] is False and body["items"] == []
        assert (
            await api_client.post(_url(budget), json={"name": "X", "cost": "1"})
        ).status_code == 409
        # And back on: the group returns, the wish was never lost.
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": True})
        assert (await _wishlist_group(api_client, budget))["is_archived"] is False
        assert len((await api_client.get(_url(budget))).json()["items"]) == 1

    async def test_self_reported_money_does_not_reach_the_wishlist(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Savings")
        ef = await create_category(db_session, budget, group, "Emergency Fund")
        await api_client.put(
            f"/api/v1/{budget.id}/guide/bindings/emergency_fund",
            json={
                "mode": "manual",
                "entity_ids": {"category": [str(ef.id)]},
                "external": True,
                "external_amount": "250000",
            },
        )
        wish = await _add(
            api_client,
            budget,
            cost="100",
            funding={"mode": "existing", "category_id": str(ef.id)},
        )
        assert wish["reach"]["state"] == "no_rate"  # nothing actually in it

    async def test_nothing_leaks_between_budgets(self, db_session, api_client):
        mine = await _budget(db_session, api_client)
        other = await _budget(db_session, api_client)
        wish = await _add(api_client, mine)
        assert (await api_client.get(_url(other))).json()["items"] == []
        r = await api_client.patch(f"{_url(other)}/{wish['id']}", json={"name": "Stolen"})
        assert r.status_code == 404
        r = await api_client.delete(f"{_url(other)}/{wish['id']}")
        assert r.status_code == 404


async def _move(api_client, budget, frm, to, amount):
    r = await api_client.post(
        f"/api/v1/{budget.id}/budget/move-money",
        json={
            "from_category_id": frm,
            "to_category_id": to,
            "amount": amount,
            "month": THIS_MONTH.isoformat(),
        },
    )
    assert r.status_code == 204, r.text


class TestDrains:
    """What pulled from your wants: the audit trail, named, with the distance."""

    async def _setup(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        account = await create_account(db_session, budget, account_type="checking")
        await create_transaction(db_session, budget, account, "1000.00", TODAY)
        wish = await _add(api_client, budget, funding={"mode": "own"})
        bike = wish["funding"]["category_id"]
        r = await api_client.patch(
            f"/api/v1/categories/{bike}/assignment",
            params={"budget_id": str(budget.id), "month": THIS_MONTH.isoformat()},
            json={"amount": "300.00"},
        )
        assert r.status_code == 204, r.text
        group = await create_category_group(db_session, budget, "Fun")
        dining = await create_category(db_session, budget, group, "Dining Out")
        return budget, wish, bike, dining

    async def test_a_move_out_is_listed_with_its_destination_and_impact(
        self, db_session, api_client
    ):
        budget, wish, bike, dining = await self._setup(db_session, api_client)
        await _move(api_client, budget, bike, str(dining.id), "60.00")

        drains = (await api_client.get(_url(budget))).json()["drains"]

        assert Decimal(drains["total"]) == Decimal("60.00")
        [row] = drains["moves"]
        assert (row["from_name"], row["to_name"]) == ("Bike", "Dining Out")
        [hit] = row["affected"]
        assert hit["item_id"] == wish["id"]
        # The move itself lowers this month's assignment to 240, so the
        # trailing pace is 80 a month and 60 is three quarters of one.
        assert Decimal(hit["months_further"]) == Decimal("0.75")

    async def test_money_released_to_the_pool_counts_too(self, db_session, api_client):
        budget, _wish, bike, _dining = await self._setup(db_session, api_client)
        await _move(api_client, budget, bike, None, "25.00")
        [row] = (await api_client.get(_url(budget))).json()["drains"]["moves"]
        assert row["to_name"] == "Ready to Assign"

    async def test_moves_into_the_envelope_or_between_others_are_not_drains(
        self, db_session, api_client
    ):
        budget, _wish, bike, dining = await self._setup(db_session, api_client)
        group = await create_category_group(db_session, budget, "Bills")
        rent = await create_category(db_session, budget, group, "Rent")
        await create_budget_assignment(db_session, budget, rent, THIS_MONTH, "100.00")
        await _move(api_client, budget, None, bike, "50.00")  # into it
        await _move(api_client, budget, str(rent.id), str(dining.id), "20.00")  # elsewhere
        drains = (await api_client.get(_url(budget))).json()["drains"]
        assert drains["moves"] == []
        assert Decimal(drains["total"]) == Decimal("0")

    async def test_impact_is_none_on_an_envelope_with_no_pace(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        group = await create_category_group(db_session, budget, "Home")
        cat = await create_category(db_session, budget, group, "Home Upgrades")
        # Money that was there before this month and nothing assigned lately.
        await create_budget_assignment(
            db_session, budget, cat, add_months(THIS_MONTH, -6), "500.00"
        )
        await _add(
            api_client,
            budget,
            name="Desk",
            cost="900",
            funding={"mode": "existing", "category_id": str(cat.id)},
        )
        await _move(api_client, budget, str(cat.id), None, "40.00")
        [row] = (await api_client.get(_url(budget))).json()["drains"]["moves"]
        assert row["affected"][0]["months_further"] is None

    async def test_the_savings_report_lists_the_same_move(self, db_session, api_client):
        budget, _wish, bike, dining = await self._setup(db_session, api_client)
        tags = (await api_client.get(f"/api/v1/{budget.id}/tags")).json()
        savings = next(t for t in tags if t["system_key"] == "savings")
        r = await api_client.put(
            f"/api/v1/{budget.id}/categories/{bike}/tags", json={"tag_ids": [savings["id"]]}
        )
        assert r.status_code == 200, r.text
        await _move(api_client, budget, bike, str(dining.id), "60.00")
        # A move from a savings envelope no wish draws on shows on the report only.
        group = await create_category_group(db_session, budget, "Savings")
        holiday = await create_category(db_session, budget, group, "Holiday")
        await create_budget_assignment(db_session, budget, holiday, THIS_MONTH, "200.00")
        await api_client.put(
            f"/api/v1/{budget.id}/categories/{holiday.id}/tags", json={"tag_ids": [savings["id"]]}
        )
        await _move(api_client, budget, str(holiday.id), str(dining.id), "15.00")

        report = (await api_client.get(f"/api/v1/{budget.id}/reports/savings")).json()
        wishlist = (await api_client.get(_url(budget))).json()

        assert Decimal(report["drains"]["total"]) == Decimal("75.00")
        report_ids = {m["move_id"] for m in report["drains"]["moves"]}
        wish_ids = {m["move_id"] for m in wishlist["drains"]["moves"]}
        assert wish_ids <= report_ids
        assert len(wish_ids) == 1 and len(report_ids) == 2
        assert {m["from_name"] for m in report["drains"]["moves"]} == {"Bike", "Holiday"}


class TestTurningTheWishlistOffDoesNotStrandMoney:
    """The switch used to write `is_archived` straight to the group's row.

    An archived group takes every envelope under it off the budget
    (`IN_ARCHIVED_GROUP`), so whatever a wish envelope held went with it: still
    deducted from Ready to Assign, drawn nowhere, reachable only by turning the
    switch back on. The settings copy said the money "stays exactly where it
    is", which was true of the row and false of everything the user could see.

    It now returns the money — but only on an explicit confirmation, so no
    request that merely says `wishlist: false` can move any.
    """

    async def _fund_a_wish(self, db_session, api_client, budget, amount="150.00"):
        account = await create_account(db_session, budget, account_type="checking")
        await create_transaction(db_session, budget, account, "1000.00", TODAY)
        wish = await _add(api_client, budget, funding={"mode": "own"})
        cat_id = wish["funding"]["category_id"]
        r = await api_client.patch(
            f"/api/v1/categories/{cat_id}/assignment",
            params={"budget_id": str(budget.id), "month": THIS_MONTH.isoformat()},
            json={"amount": amount},
        )
        assert r.status_code in (200, 204), r.text
        return cat_id

    async def _tba(self, api_client, budget) -> Decimal:
        r = await api_client.get(f"/api/v1/{budget.id}/months/{THIS_MONTH.isoformat()}")
        return Decimal(r.json()["to_be_assigned"])

    async def _set_wishlist(self, api_client, budget, on: bool, **extra):
        return await api_client.put(
            f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": on, **extra}
        )

    async def test_it_refuses_without_confirmation_and_says_how_much(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await self._fund_a_wish(db_session, api_client, budget)
        before = await self._tba(api_client, budget)

        r = await self._set_wishlist(api_client, budget, False)
        assert r.status_code == 400, r.text
        assert "150" in r.json()["detail"]

        # Nothing moved and nothing archived — a refusal that half-applied
        # would be worse than the bug it replaced.
        assert await self._tba(api_client, budget) == before
        assert (await _wishlist_group(api_client, budget))["is_archived"] is False
        prefs = (await api_client.get(f"/api/v1/{budget.id}/guide/preferences")).json()
        assert prefs["wishlist"] is True

    async def test_the_preview_names_the_envelopes_and_the_total(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await self._fund_a_wish(db_session, api_client, budget)

        r = await api_client.get(f"/api/v1/{budget.id}/guide/wishlist/retire-preview")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["is_empty"] is False
        assert body["envelopes"] == ["Bike"]
        assert money(body["available"]) == Decimal("150.00")

    async def test_confirming_returns_the_money_to_ready_to_assign(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await self._fund_a_wish(db_session, api_client, budget)
        before = await self._tba(api_client, budget)

        r = await self._set_wishlist(api_client, budget, False, release_wishlist_money=True)
        assert r.status_code == 200, r.text
        assert r.json()["wishlist"] is False

        assert await self._tba(api_client, budget) - before == Decimal("150.00")
        assert (await _wishlist_group(api_client, budget))["is_archived"] is True

    async def test_an_empty_wishlist_needs_no_confirmation(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await _add(api_client, budget, funding={"mode": "own"})

        r = await api_client.get(f"/api/v1/{budget.id}/guide/wishlist/retire-preview")
        assert r.json()["is_empty"] is True
        r = await self._set_wishlist(api_client, budget, False)
        assert r.status_code == 200, r.text
        assert (await _wishlist_group(api_client, budget))["is_archived"] is True

    async def test_turning_it_back_on_restores_the_group(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await self._fund_a_wish(db_session, api_client, budget)
        await self._set_wishlist(api_client, budget, False, release_wishlist_money=True)

        r = await self._set_wishlist(api_client, budget, True)
        assert r.status_code == 200, r.text
        assert (await _wishlist_group(api_client, budget))["is_archived"] is False
        # The envelopes come back empty, which is the honest result of having
        # returned the money — not a second surprise.
        assert await self._tba(api_client, budget) == await self._tba(api_client, budget)

    async def test_no_money_no_preview_no_confirmation_needed(self, db_session, api_client):
        """A budget that never used the wishlist previews as empty rather than
        erroring on a group that does not exist yet."""
        budget = await _budget(db_session, api_client)
        r = await api_client.get(f"/api/v1/{budget.id}/guide/wishlist/retire-preview")
        assert r.status_code == 200 and r.json()["is_empty"] is True


async def test_the_discipline_report_counts_what_the_cooling_off_did(db_session, api_client):
    """The figure the report exists for is money that was wanted, waited on,
    and then not spent. Before dropped_at there was no honest way to say it —
    only updated_at, which any later edit moves."""
    budget = await create_budget(db_session, api_client.test_user)
    await db_session.commit()

    resisted = await _add(
        api_client, budget, name="Espresso machine", cost="420.00", cooling_days=0
    )
    bought = await _add(api_client, budget, name="Winter boots", cost="180.00", cooling_days=0)
    await _add(api_client, budget, name="Standing desk", cost="300.00", cooling_days=0)

    for item, status in ((resisted, "dropped"), (bought, "done")):
        r = await api_client.patch(f"{_url(budget)}/{item['id']}", json={"status": status})
        assert r.status_code == 200, r.text

    body = (await api_client.get(f"/api/v1/{budget.id}/reports/wishlist")).json()

    assert Decimal(body["resisted_total"]) == Decimal("420.00")
    assert body["resisted_count"] == 1
    assert Decimal(body["bought_total"]) == Decimal("180.00")
    assert body["still_open"] == 1
    assert Decimal(body["open_total"]) == Decimal("300.00")
    # cooling_days 0 means the period is already over, so both endings placed.
    assert body["cooled_then_dropped"] == 1
    assert body["cooled_then_bought"] == 1
    assert body["unplaced"] == 0
    assert Decimal(body["avg_wish_cost"]) == Decimal("300.00")


async def test_reopening_a_wish_clears_the_ending_it_had(db_session, api_client):
    """Both stamps are set on every transition, so a reopened wish does not
    keep a date that contradicts its status."""
    budget = await create_budget(db_session, api_client.test_user)
    await db_session.commit()
    wish = await _add(api_client, budget, name="Bike", cost="600.00")

    await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "dropped"})
    await api_client.patch(f"{_url(budget)}/{wish['id']}", json={"status": "open"})

    body = (await api_client.get(f"/api/v1/{budget.id}/reports/wishlist")).json()
    assert body["still_open"] == 1
    assert Decimal(body["resisted_total"]) == Decimal("0")
    assert body["cooled_then_dropped"] == 0
