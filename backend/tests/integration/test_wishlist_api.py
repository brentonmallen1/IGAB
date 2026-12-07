"""The wishlist API, endpoint by endpoint.

The wishlist is not part of the budget: an item names the envelope it would
come out of, read-only, and is waited on, then bought or let go. Each class
here is one endpoint, or one fact every item carries.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from igab.db.models import ChangeLog, wishlist_mark_seen
from igab.utils.clock import today_utc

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

TODAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)
D = Decimal


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Trailhead Outfitters tent")
    body.setdefault("price", "300")
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(_url(budget), json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _list(api_client, budget, **params):
    params.setdefault("today", TODAY.isoformat())
    r = await api_client.get(_url(budget), params=params)
    assert r.status_code == 200, r.text
    return r.json()


async def _seen_by(db_session, item) -> set:
    """Who has opened `item` since its mark was reached (`wishlist_mark_seen`)."""
    rows = await db_session.execute(
        select(wishlist_mark_seen.c.user_id).where(wishlist_mark_seen.c.wish_id == item["id"])
    )
    return set(rows.scalars())


async def _post(api_client, budget, item, action, **body):
    body.setdefault("client_today", TODAY.isoformat())
    return await api_client.post(f"{_url(budget)}/{item['id']}/{action}", json=body)


async def _at_its_mark(api_client, budget, **body):
    """An item out of Hobbies ($420) whose mark is reached: $280 seen, at
    or under $300."""
    made = await _add(
        api_client,
        budget,
        category_id=str(budget.hobbies.id),
        mark_kind="at_or_under",
        mark_value="300",
        **body,
    )
    seen = today_utc()
    r = await api_client.post(
        f"{_url(budget)}/{made['id']}/prices",
        json={"price": "280", "seen_on": seen.isoformat(), "client_today": seen.isoformat()},
    )
    assert r.status_code == 201, r.text
    return made


async def _noticed(api_client, budget, item):
    return await api_client.post(
        f"{_url(budget)}/{item['id']}/noticed", params={"today": TODAY.isoformat()}
    )


@pytest.fixture
async def budget(api_client, db_session):
    """A household budget with a Hobbies envelope holding $420 this month."""
    budget = await create_budget(db_session, api_client.test_user)
    group = await create_category_group(db_session, budget, "Everyday")
    budget.hobbies = await create_category(db_session, budget, group, "Hobbies")
    checking = await create_account(db_session, budget, "Harborstone Checking")
    await create_transaction(db_session, budget, checking, "1000.00", MONTH)
    await create_budget_assignment(db_session, budget, budget.hobbies, MONTH, "420.00")
    await db_session.flush()
    return budget


class TestAdding:
    async def test_an_item_with_everything_it_carries(self, api_client, budget):
        made = await _add(
            api_client,
            budget,
            vendor="  Trailhead Outfitters ",
            url="https://trailhead.example/tent",
            notes="Two-person",
            wait_reason="After the lake trip.",
            category_id=str(budget.hobbies.id),
            cooling_days=14,
        )
        assert made["status"] == "wanted"
        assert made["vendor"] == "Trailhead Outfitters"
        assert made["price"] == 300
        assert made["added_on"] == TODAY.isoformat()
        assert made["cooling_until"] == (TODAY + timedelta(days=14)).isoformat()
        assert made["cooling"] == {
            "until": (TODAY + timedelta(days=14)).isoformat(),
            "days_left": 14,
            "days_past": None,
        }
        assert made["envelope"] == {
            "category_id": str(budget.hobbies.id),
            "name": "Hobbies",
            "available": 420,
        }
        assert made["priority_share"] is None
        assert made["price_seen"] is None
        assert made["is_priority"] is False
        assert made["tag_ids"] == []
        assert made["picture_key"] is None
        assert (made["check_cadence"], made["mark_kind"]) == ("off", "none")

    async def test_the_usual_cool_off_comes_from_settings(self, api_client, budget):
        r = await api_client.put(f"{_url(budget)}/settings", json={"cooling_days": 9})
        assert r.json() == {"cooling_days": 9}
        made = await _add(api_client, budget)
        assert made["cooling_until"] == (TODAY + timedelta(days=9)).isoformat()

    async def test_no_envelope_is_fine(self, api_client, budget):
        made = await _add(api_client, budget)
        assert made["envelope"] is None

    async def test_adding_touches_nothing_in_the_budget(self, api_client, db_session, budget):
        """No envelope, no goal, no money: the wishlist only reads."""
        before = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        await _add(api_client, budget, category_id=str(budget.hobbies.id))
        after = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert before == after

    async def test_limits_are_served(self, api_client, budget):
        limits = (await _list(api_client, budget))["limits"]
        assert limits["max_cooling_days"] == 365
        assert limits["max_name"] == 200
        r = await api_client.post(_url(budget), json={"name": "x", "cooling_days": 366})
        assert r.status_code == 422

    async def test_a_percent_mark_counts_from_the_price_it_was_set_at(self, api_client, budget):
        made = await _add(
            api_client,
            budget,
            category_id=str(budget.hobbies.id),
            mark_kind="drop_pct",
            mark_value="20",
        )
        assert made["mark_from"] == 300
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"price": "280", "mark_value": "25"}
        )
        assert r.json()["mark_from"] == 280
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"mark_kind": "none"})
        assert r.json()["mark_from"] is None


class TestALink:
    """A wish's link is a web address or nothing (`wishlist.link_error`),
    on the add and the edit alike — the chat and the MCP meet the same rule."""

    @pytest.mark.parametrize(
        "url", ["javascript:alert(1)", "ftp://files.example/tent.pdf"], ids=["javascript", "ftp"]
    )
    async def test_one_that_is_not_a_web_address_is_refused(self, api_client, budget, url):
        r = await api_client.post(
            _url(budget), json={"name": "Tent", "url": url, "client_today": TODAY.isoformat()}
        )
        assert r.status_code == 409, r.text
        assert "web address" in r.json()["detail"]
        made = await _add(api_client, budget, url="https://trailhead.example/tent")
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"url": url})
        assert r.status_code == 409, r.text
        assert (await _list(api_client, budget))["items"][0]["url"] == (
            "https://trailhead.example/tent"
        )

    async def test_none_and_blank_are_still_no_link(self, api_client, budget):
        made = await _add(api_client, budget, url="https://trailhead.example/tent")
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"url": ""})
        assert (r.status_code, r.json()["url"]) == (200, None)
        assert (await _add(api_client, budget, url=None))["url"] is None


class TestReading:
    async def test_the_list_holds_every_live_item(self, api_client, budget):
        kept = await _add(api_client, budget, name="Camp stove")
        gone = await _add(api_client, budget, name="Kayak")
        await api_client.delete(f"{_url(budget)}/{gone['id']}")
        listed = await _list(api_client, budget)
        assert [i["id"] for i in listed["items"]] == [kept["id"]]
        assert listed["enabled"] is True

    async def test_a_get_writes_nothing(self, api_client, db_session, budget):
        await _add(api_client, budget, category_id=str(budget.hobbies.id))
        count = select(func.count()).select_from(ChangeLog).where(ChangeLog.budget_id == budget.id)
        before = await db_session.scalar(count)
        await _list(api_client, budget)
        await api_client.get(f"{_url(budget)}/attention")
        assert await db_session.scalar(count) == before

    async def test_cooling_is_for_the_day_the_browser_names(self, api_client, budget):
        await _add(api_client, budget, cooling_days=1)
        today = (await _list(api_client, budget))["items"][0]["cooling"]
        assert today["days_left"] == 1
        later = (await _list(api_client, budget, today=(TODAY + timedelta(days=3)).isoformat()))[
            "items"
        ][0]["cooling"]
        assert (later["days_left"], later["days_past"]) == (0, 2)

    async def test_figures_for_the_range(self, api_client, budget):
        old = await _add(api_client, budget, name="Kayak", price="600", cooling_days=0)
        await _post(api_client, budget, old, "let-go")
        lamp = await _add(api_client, budget, name="Desk lamp", cooling_days=0)
        await _post(api_client, budget, lamp, "bought", on=TODAY.isoformat())
        figures = (await _list(api_client, budget))["figures"]
        assert figures["range"] == "year"
        assert (figures["let_go_count"], figures["not_spent_total"]) == (1, 600)
        assert (figures["bought_count"], figures["bought_after_cooling"]) == (1, 1)
        assert figures["shortest"] == {"days": 0, "item_id": lamp["id"], "name": "Desk lamp"}
        assert (await _list(api_client, budget, range="all"))["figures"]["range"] == "all"


class TestEditing:
    async def test_every_field_round_trips_and_clears(self, api_client, budget):
        made = await _add(api_client, budget)
        url = f"{_url(budget)}/{made['id']}"
        changed = (
            await api_client.patch(
                url,
                json={
                    "name": "Tent, three-person",
                    "vendor": "Trailhead Outfitters",
                    "price": "350",
                    "url": "https://trailhead.example/tent-3p",
                    "notes": "Roomier",
                    "wait_reason": "Summer.",
                    "category_id": str(budget.hobbies.id),
                    "cooling_until": "2026-10-01",
                    "check_cadence": "weekly",
                    "mark_kind": "at_or_under",
                    "mark_value": "300",
                },
            )
        ).json()
        assert changed["name"] == "Tent, three-person"
        assert changed["price"] == 350
        assert changed["envelope"]["name"] == "Hobbies"
        assert changed["cooling_until"] == "2026-10-01"
        assert (changed["check_cadence"], changed["mark_kind"], changed["mark_value"]) == (
            "weekly",
            "at_or_under",
            300,
        )
        cleared = (
            await api_client.patch(
                url,
                json={
                    "vendor": " ",
                    "url": None,
                    "wait_reason": "",
                    "category_id": None,
                    "cooling_until": None,
                },
            )
        ).json()
        assert (cleared["vendor"], cleared["url"], cleared["wait_reason"]) == (None, None, None)
        assert (cleared["envelope"], cleared["cooling_until"]) == (None, None)

    async def test_cool_off_in_days_counts_from_the_day_added(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=30)
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"cooling_days": 7})
        assert r.json()["cooling_until"] == (TODAY + timedelta(days=7)).isoformat()

    async def test_both_spellings_of_the_cool_off_are_refused(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}",
            json={"cooling_days": 7, "cooling_until": "2026-10-01"},
        )
        assert r.status_code == 422

    async def test_an_edit_never_ends_an_item(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"status": "bought"})
        assert r.json()["status"] == "wanted"


class TestBought:
    async def test_today_with_what_was_paid(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=0)
        r = await _post(api_client, budget, made, "bought", on=TODAY.isoformat(), paid="279.99")
        assert r.status_code == 200, r.text
        assert (r.json()["status"], r.json()["bought_on"], r.json()["paid"]) == (
            "bought",
            TODAY.isoformat(),
            279.99,
        )

    async def test_it_serves_how_it_ended(self, api_client, budget):
        """The History row's "0 days · 7 early", as the figures count it; a
        wanted item has not ended."""
        made = await _add(api_client, budget, cooling_days=7)
        assert made["ending"] is None
        r = await _post(api_client, budget, made, "bought", on=TODAY.isoformat())
        assert r.json()["ending"] == {
            "on": TODAY.isoformat(),
            "days": 0,
            "vs_cooling": -7,
            "waited_out": False,
        }
        listed = await _list(api_client, budget)
        [row] = [i for i in listed["items"] if i["id"] == made["id"]]
        assert row["ending"] == r.json()["ending"]

    async def test_paid_left_blank_is_not_said(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _post(api_client, budget, made, "bought", on=TODAY.isoformat())
        assert r.json()["paid"] is None

    async def test_another_day_before_it_was_added_is_refused(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _post(
            api_client, budget, made, "bought", on=(TODAY - timedelta(days=1)).isoformat()
        )
        assert r.status_code == 409
        assert "added on" in r.json()["detail"]

    async def test_a_day_that_has_not_come_is_refused(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _post(
            api_client, budget, made, "bought", on=(TODAY + timedelta(days=1)).isoformat()
        )
        assert r.status_code == 409

    async def test_only_once(self, api_client, budget):
        made = await _add(api_client, budget)
        await _post(api_client, budget, made, "bought", on=TODAY.isoformat())
        again = await _post(api_client, budget, made, "bought", on=TODAY.isoformat())
        assert again.status_code == 409

    async def test_it_never_touches_the_envelope(self, api_client, db_session, budget):
        made = await _add(api_client, budget, category_id=str(budget.hobbies.id))
        r = await _post(api_client, budget, made, "bought", on=TODAY.isoformat(), paid="300")
        assert r.json()["envelope"]["available"] == 420


class TestLetGoAndPutBack:
    async def test_let_go_today_with_a_reason(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await _post(api_client, budget, made, "let-go", reason="  Borrowed one instead. ")
        assert r.status_code == 200, r.text
        assert (r.json()["status"], r.json()["let_go_on"], r.json()["let_go_reason"]) == (
            "let_go",
            TODAY.isoformat(),
            "Borrowed one instead.",
        )

    async def test_put_back_starts_a_fresh_cool_off_of_its_length(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=10)
        await _post(api_client, budget, made, "let-go")
        later = TODAY + timedelta(days=20)
        r = await _post(api_client, budget, made, "put-back", client_today=later.isoformat())
        assert r.status_code == 200, r.text
        back = r.json()
        assert back["status"] == "wanted"
        assert back["cooling_until"] == (later + timedelta(days=10)).isoformat()
        assert back["added_on"] == later.isoformat(), "it counts as added the day it came back"
        assert (back["let_go_on"], back["let_go_reason"]) == (None, None)

    async def test_after_a_put_back_everything_counts_from_the_day_it_came_back(
        self, api_client, budget
    ):
        """Put back is "just added": the weeks on the Let go list are never
        counted as waiting. Before, the item kept its first date, so a
        purchase 12 days after coming back read as 32 days of patience, and
        an end typed by hand was measured from the first date — a 7-day end
        stored as a 27-day cool-off, which the next put back then restarted."""
        made = await _add(api_client, budget, name="Kayak", cooling_days=10, price="600")
        await _post(api_client, budget, made, "let-go")
        back_on = TODAY + timedelta(days=20)
        await _post(api_client, budget, made, "put-back", client_today=back_on.isoformat())
        listed = await _list(api_client, budget, today=back_on.isoformat())
        assert listed["figures"]["let_go_count"] == 0, "it was not let go after all"

        url = f"{_url(budget)}/{made['id']}"
        edited = await api_client.patch(
            url, json={"cooling_until": (back_on + timedelta(days=7)).isoformat()}
        )
        assert edited.json()["cooling_days"] == 7

        refused = await _post(
            api_client,
            budget,
            made,
            "bought",
            on=(back_on - timedelta(days=1)).isoformat(),
            client_today=(back_on + timedelta(days=12)).isoformat(),
        )
        assert refused.status_code == 409, "it was on the Let go list that day"

        bought_on = back_on + timedelta(days=12)
        await _post(
            api_client,
            budget,
            made,
            "bought",
            on=bought_on.isoformat(),
            client_today=bought_on.isoformat(),
        )
        figures = (await _list(api_client, budget, today=bought_on.isoformat()))["figures"]
        assert figures["shortest"] == {"days": 12, "item_id": made["id"], "name": "Kayak"}
        assert (figures["bought_count"], figures["bought_after_cooling"]) == (1, 1)

    async def test_let_go_and_put_back_twice_keeps_the_same_length(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=10)
        assert made["cooling_days"] == 10
        for later in (TODAY + timedelta(days=20), TODAY + timedelta(days=50)):
            await _post(api_client, budget, made, "let-go", client_today=later.isoformat())
            back = (
                await _post(api_client, budget, made, "put-back", client_today=later.isoformat())
            ).json()
            assert back["cooling_days"] == 10
            assert back["cooling_until"] == (later + timedelta(days=10)).isoformat()

    async def test_editing_the_cool_off_stores_its_length(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=10)
        url = f"{_url(budget)}/{made['id']}"
        by_days = (await api_client.patch(url, json={"cooling_days": 21})).json()
        assert by_days["cooling_days"] == 21
        by_date = (
            await api_client.patch(
                url, json={"cooling_until": (TODAY + timedelta(days=5)).isoformat()}
            )
        ).json()
        assert by_date["cooling_days"] == 5
        cleared = (await api_client.patch(url, json={"cooling_until": None})).json()
        assert cleared["cooling_days"] is None

    async def test_put_back_after_a_zero_day_cool_off_is_not_cooling(self, api_client, budget):
        made = await _add(api_client, budget, cooling_days=0)
        await _post(api_client, budget, made, "let-go")
        back = (await _post(api_client, budget, made, "put-back")).json()
        assert back["cooling"]["days_left"] == 0

    async def test_only_what_was_let_go_can_be_put_back(self, api_client, budget):
        made = await _add(api_client, budget)
        assert (await _post(api_client, budget, made, "put-back")).status_code == 409
        await _post(api_client, budget, made, "bought", on=TODAY.isoformat())
        assert (await _post(api_client, budget, made, "put-back")).status_code == 409


class TestPriority:
    async def test_setting_one_replaces_the_owners_current_one(self, api_client, budget):
        tent = await _add(api_client, budget, name="Tent")
        stove = await _add(api_client, budget, name="Camp stove")
        first = (await _post(api_client, budget, tent, "priority", on=True)).json()
        assert first["item"]["is_priority"] is True and first["replaced"] is None

        second = (await _post(api_client, budget, stove, "priority", on=True)).json()
        assert second["item"]["is_priority"] is True
        assert second["replaced"]["id"] == tent["id"]
        assert second["replaced"]["is_priority"] is False

    async def test_the_household_and_each_member_have_one_each(
        self, api_client, db_session, budget
    ):
        sam = await create_user(db_session)
        await add_budget_member(db_session, budget, sam)
        await db_session.flush()
        mine = await _add(
            api_client, budget, name="Tent", owner_user_id=str(api_client.test_user.id)
        )
        sams = await _add(api_client, budget, name="Headphones", owner_user_id=str(sam.id))
        ours = await _add(api_client, budget, name="Pan", owner_user_id=None)
        for item in (mine, sams, ours):
            r = (await _post(api_client, budget, item, "priority", on=True)).json()
            assert r["replaced"] is None
        pinned = {i["id"] for i in (await _list(api_client, budget))["items"] if i["is_priority"]}
        assert pinned == {mine["id"], sams["id"], ours["id"]}

    async def test_turning_it_off(self, api_client, budget):
        tent = await _add(api_client, budget)
        await _post(api_client, budget, tent, "priority", on=True)
        r = (await _post(api_client, budget, tent, "priority", on=False)).json()
        assert r["item"]["is_priority"] is False and r["replaced"] is None

    async def test_only_an_item_still_wanted(self, api_client, budget):
        tent = await _add(api_client, budget)
        await _post(api_client, budget, tent, "let-go")
        assert (await _post(api_client, budget, tent, "priority", on=True)).status_code == 409

    async def test_ending_a_priority_frees_the_slot(self, api_client, budget):
        tent = await _add(api_client, budget, name="Tent")
        await _post(api_client, budget, tent, "priority", on=True)
        await _post(api_client, budget, tent, "bought", on=TODAY.isoformat())
        stove = await _add(api_client, budget, name="Stove")
        r = (await _post(api_client, budget, stove, "priority", on=True)).json()
        assert r["replaced"] is None

    async def test_an_item_sharing_its_envelope_says_what_it_would_leave(self, api_client, budget):
        tent = await _add(api_client, budget, name="Tent", category_id=str(budget.hobbies.id))
        await _post(api_client, budget, tent, "priority", on=True)
        stove = await _add(
            api_client,
            budget,
            name="Camp stove",
            price="119",
            category_id=str(budget.hobbies.id),
        )
        assert stove["priority_share"] == {
            "item_id": tent["id"],
            "name": "Tent",
            "price": tent["price_now"],
            "available": 420,
            "left_after": 301,
        }


class TestTags:
    async def _tag(self, api_client, budget, name):
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": name})
        assert r.status_code == 201, r.text
        return r.json()

    async def test_create_list_and_put_on_items(self, api_client, budget):
        camping = await self._tag(api_client, budget, "Camping")
        assert camping["wanted"] == 0
        made = await _add(api_client, budget, tag_ids=[camping["id"]])
        assert made["tag_ids"] == [camping["id"]]
        listed = (await api_client.get(f"{_url(budget)}/tags")).json()
        assert [(t["name"], t["wanted"]) for t in listed] == [("Camping", 1)]
        assert (await _list(api_client, budget))["tags"] == listed

    async def test_a_name_is_taken_whatever_its_case(self, api_client, budget):
        await self._tag(api_client, budget, "Camping")
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": "camping"})
        assert r.status_code == 409

    async def test_rename(self, api_client, budget):
        camping = await self._tag(api_client, budget, "Camping")
        r = await api_client.patch(
            f"{_url(budget)}/tags/{camping['id']}", json={"name": "Outdoors"}
        )
        assert r.json()["name"] == "Outdoors"

    async def test_merge_moves_the_items_and_removes_the_tag(self, api_client, budget):
        camping = await self._tag(api_client, budget, "Camping")
        outdoors = await self._tag(api_client, budget, "Outdoors")
        both = await _add(api_client, budget, name="Tent", tag_ids=[camping["id"], outdoors["id"]])
        one = await _add(api_client, budget, name="Stove", tag_ids=[camping["id"]])
        r = await api_client.post(
            f"{_url(budget)}/tags/{camping['id']}/merge", json={"into": outdoors["id"]}
        )
        assert r.status_code == 200, r.text
        assert (r.json()["name"], r.json()["wanted"]) == ("Outdoors", 2)
        items = {i["id"]: i["tag_ids"] for i in (await _list(api_client, budget))["items"]}
        assert items == {both["id"]: [outdoors["id"]], one["id"]: [outdoors["id"]]}
        assert [t["name"] for t in (await api_client.get(f"{_url(budget)}/tags")).json()] == [
            "Outdoors"
        ]

    async def test_merging_into_itself_is_refused(self, api_client, budget):
        camping = await self._tag(api_client, budget, "Camping")
        r = await api_client.post(
            f"{_url(budget)}/tags/{camping['id']}/merge", json={"into": camping["id"]}
        )
        assert r.status_code == 409

    async def test_delete_takes_it_off_and_keeps_the_items(self, api_client, budget):
        camping = await self._tag(api_client, budget, "Camping")
        made = await _add(api_client, budget, tag_ids=[camping["id"]])
        r = await api_client.delete(f"{_url(budget)}/tags/{camping['id']}")
        assert r.status_code == 204
        [item] = (await _list(api_client, budget))["items"]
        assert (item["id"], item["tag_ids"]) == (made["id"], [])

    async def test_another_budgets_tag_is_not_found(self, api_client, db_session, budget):
        other = await create_budget(db_session, api_client.test_user)
        theirs = await self._tag(api_client, other, "Theirs")
        r = await api_client.post(
            _url(budget),
            json={"name": "Tent", "tag_ids": [theirs["id"]], "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 404


class TestSimilar:
    async def test_the_same_link_or_a_close_name(self, api_client, budget):
        tent = await _add(
            api_client, budget, name="Trailhead two-person tent", url="https://trailhead.example/t"
        )
        await _add(api_client, budget, name="Bytewise headphones")
        by_name = (
            await api_client.post(
                f"{_url(budget)}/similar", json={"name": "Trailhead 2 person tent"}
            )
        ).json()
        assert [(s["item"]["id"], s["reason"]) for s in by_name] == [(tent["id"], "name")]
        by_link = (
            await api_client.post(
                f"{_url(budget)}/similar",
                json={"name": "Shelter", "url": "https://trailhead.example/t"},
            )
        ).json()
        assert [(s["item"]["id"], s["reason"]) for s in by_link] == [(tent["id"], "link")]

    async def test_nothing_typed_finds_nothing(self, api_client, budget):
        await _add(api_client, budget)
        assert (await api_client.post(f"{_url(budget)}/similar", json={})).json() == []

    async def test_the_item_being_edited_is_not_like_itself(self, api_client, budget):
        tent = await _add(api_client, budget, name="Tent")
        r = await api_client.post(
            f"{_url(budget)}/similar", json={"name": "Tent", "exclude_id": tent["id"]}
        )
        assert r.json() == []


class TestAttention:
    async def test_no_mark_no_dot(self, api_client, budget):
        await _add(api_client, budget, category_id=str(budget.hobbies.id))
        r = await api_client.get(f"{_url(budget)}/attention", params={"today": TODAY.isoformat()})
        assert r.json() == {"dot": False}

    async def test_noticed_stamps_the_opener_and_records_nothing(
        self, api_client, db_session, budget
    ):
        made = await _at_its_mark(api_client, budget)
        count = select(func.count()).select_from(ChangeLog).where(ChangeLog.budget_id == budget.id)
        before = await db_session.scalar(count)
        r = await _noticed(api_client, budget, made)
        assert r.status_code == 204
        assert await db_session.scalar(count) == before
        assert await _seen_by(db_session, made) == {api_client.test_user.id}

    async def test_only_the_people_an_item_is_for_mark_it_seen(
        self, api_client, db_session, budget
    ):
        """Opening Sam's item must not clear Sam's dot; opening a household
        item clears only the opener's — Sam still has his."""
        sam = await create_user(db_session)
        await add_budget_member(db_session, budget, sam)
        await db_session.flush()
        sams = await _at_its_mark(api_client, budget, name="Headphones", owner_user_id=str(sam.id))
        ours = await _at_its_mark(api_client, budget, name="Pan", owner_user_id=None)
        for item in (sams, ours):
            r = await _noticed(api_client, budget, item)
            assert r.status_code == 204
        assert await _seen_by(db_session, sams) == set()
        assert await _seen_by(db_session, ours) == {api_client.test_user.id}


class TestDeleting:
    async def test_it_is_gone_from_the_list_and_its_tags_counts(self, api_client, budget):
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": "Camping"})
        made = await _add(api_client, budget, tag_ids=[r.json()["id"]])
        assert (await api_client.delete(f"{_url(budget)}/{made['id']}")).status_code == 204
        listed = await _list(api_client, budget)
        assert listed["items"] == []
        assert listed["tags"][0]["wanted"] == 0

    async def test_an_unknown_item_is_not_found(self, api_client, budget):
        r = await api_client.delete(f"{_url(budget)}/00000000-0000-0000-0000-000000000001")
        assert r.status_code == 404


class TestSwitchedOff:
    async def test_off_hides_it_and_refuses_writes(self, api_client, budget):
        made = await _add(api_client, budget, category_id=str(budget.hobbies.id))
        r = await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        assert r.status_code == 200, r.text
        listed = await _list(api_client, budget)
        assert (listed["enabled"], listed["items"]) == (False, [])
        r = await api_client.post(
            _url(budget), json={"name": "Kayak", "client_today": TODAY.isoformat()}
        )
        assert r.status_code == 409
        assert (await _post(api_client, budget, made, "let-go")).status_code == 409
        r = await api_client.get(f"{_url(budget)}/attention")
        assert r.json() == {"dot": False}

    async def test_switching_it_off_moves_no_money(self, api_client, budget):
        await _add(api_client, budget, category_id=str(budget.hobbies.id))
        before = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        after = (await api_client.get(f"/api/v1/{budget.id}/categories")).json()
        assert before == after

    async def test_back_on_everything_is_where_it_was(self, api_client, budget):
        made = await _add(api_client, budget)
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": True})
        assert [i["id"] for i in (await _list(api_client, budget))["items"]] == [made["id"]]


class TestTheReport:
    async def test_the_series_for_the_range(self, api_client, budget):
        kayak = await _add(api_client, budget, name="Kayak", price="600", cooling_days=0)
        await _post(api_client, budget, kayak, "let-go", reason="Borrowed one.")
        drone = await _add(api_client, budget, name="Drone", price="400", cooling_days=30)
        await _post(api_client, budget, drone, "let-go")
        await _add(api_client, budget, name="Tent")
        lamp = await _add(api_client, budget, name="Desk lamp", cooling_days=0)
        await _post(api_client, budget, lamp, "bought", on=TODAY.isoformat(), paid="40")
        r = await api_client.get(
            f"/api/v1/{budget.id}/reports/wishlist",
            params={"client_today": TODAY.isoformat(), "range": "year"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["range"] == "year"
        assert (body["figures"]["let_go_count"], body["figures"]["not_spent_total"]) == (2, 1000)
        assert body["figures"]["let_go_during_cooling"] == 1
        assert body["figures"]["longest"]["name"] == "Desk lamp"
        assert body["cumulative"][-1] == {
            "month": MONTH.isoformat(),
            "amount": 1000,
            "cumulative": 1000,
            "let_go": [{"name": "Drone", "price": 400}, {"name": "Kayak", "price": 600}],
        }
        assert {row["name"]: (row["reason"], row["waited_out"]) for row in body["let_go"]} == {
            "Kayak": ("Borrowed one.", True),
            "Drone": (None, False),
        }
        assert body["cooling_days"] == 30
        assert body["figures"]["bought_total"] == 40
        assert body["figures"]["waiting"] == {
            "count": 1,
            "total": 300,
            "cooling": 1,
            "past_cooling": 0,
        }
        # Added with no owner named, both are the household's.
        assert body["by_whose"] == [{"owner_user_id": None, "total": 1000, "count": 2}]
        outcomes = {o["key"]: o["count"] for o in body["outcomes"]}
        assert outcomes["let_go_after_cooling"] == 1
        assert outcomes["let_go_during_cooling"] == 1
        assert outcomes["still_cooling"] == 1

    async def test_an_unknown_range_is_refused(self, api_client, budget):
        r = await api_client.get(f"/api/v1/{budget.id}/reports/wishlist", params={"range": "week"})
        assert r.status_code == 422
