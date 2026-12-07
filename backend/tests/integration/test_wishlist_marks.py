"""A wish's price mark, served, and the dot beside Wishlist.

A mark is reached when the latest price seen meets it AND the envelope the
item would come out of holds that price (`guide.wishlist.mark_state`). Every
item carries the answer (`mark`), and whether the person asking is someone
it is for (`for_viewer`): the owner, or any member for a household item.
The menu dot shows for them until somebody opens the item.

Prices are entered by hand here — the same history a page's reading joins —
so nothing has to be fetched.
"""

from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.ai import web
from igab.config import settings as app_settings
from igab.db.models import BudgetAssignment
from igab.utils.clock import today_server_local, today_utc

from .factories import add_budget_member, create_user
from .test_budget_membership import as_user
from .test_wishlist_api import TODAY, _add, _list, _url
from .test_wishlist_api import budget as budget  # noqa: F401  (the fixture)

#: A hand price must be for a day that has come, by the server's clock.
SEEN = today_utc()


@pytest.fixture(autouse=True)
def pictures_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))


async def _seen(api_client, budget, item, price: str, day=SEEN):
    r = await api_client.post(
        f"{_url(budget)}/{item['id']}/prices",
        json={"price": price, "seen_on": day.isoformat(), "client_today": SEEN.isoformat()},
    )
    assert r.status_code == 201, r.text
    return r.json()


async def _item(api_client, budget, item) -> dict:
    (found,) = [i for i in (await _list(api_client, budget))["items"] if i["id"] == item["id"]]
    return found


async def _dot(api_client, budget) -> bool:
    r = await api_client.get(f"{_url(budget)}/attention", params={"today": TODAY.isoformat()})
    assert r.status_code == 200, r.text
    return r.json()["dot"]


@pytest.fixture
async def sam(api_client, db_session, budget):
    """A second member of the household's budget."""
    user = await create_user(db_session, "sam.rivera@example.com")
    await add_budget_member(db_session, budget, user)
    return user


async def _marked(api_client, budget, *, owner="household", value="280", **body):
    """A Dutch oven at $300 out of Hobbies ($420), told at $280 or under."""
    if owner == "household":
        body["owner_user_id"] = None
    elif owner is not None:
        body["owner_user_id"] = str(owner)
    return await _add(
        api_client,
        budget,
        name="Dutch oven",
        vendor="Copperpot Kitchen",
        category_id=str(budget.hobbies.id),
        mark_kind="at_or_under",
        mark_value=value,
        **body,
    )


class TestTheServedMark:
    async def test_not_reached_until_a_price_meets_it(self, api_client, budget):
        item = await _marked(api_client, budget)
        assert item["mark"] == {"reached": False, "reached_at": None, "for_viewer": True}
        await _seen(api_client, budget, item, "290")
        assert (await _item(api_client, budget, item))["mark"]["reached"] is False

    async def test_reached_at_the_mark_with_the_envelope_holding_enough(self, api_client, budget):
        item = await _marked(api_client, budget)
        await _seen(api_client, budget, item, "280")
        mark = (await _item(api_client, budget, item))["mark"]
        assert mark["reached"] is True and mark["reached_at"] is not None

    async def test_not_when_the_envelope_is_a_cent_short(self, api_client, budget):
        # Hobbies holds $420.00: a mark at $500 met at $420.01 is not reached.
        item = await _marked(api_client, budget, value="500")
        await _seen(api_client, budget, item, "420.01")
        assert (await _item(api_client, budget, item))["mark"]["reached"] is False
        await _seen(api_client, budget, item, "420.00")
        assert (await _item(api_client, budget, item))["mark"]["reached"] is True

    async def test_a_household_items_mark_is_every_members(self, api_client, budget, sam):
        item = await _marked(api_client, budget)
        with as_user(sam):
            assert (await _item(api_client, budget, item))["mark"]["for_viewer"] is True

    async def test_one_persons_mark_is_theirs_alone(self, api_client, budget, sam):
        item = await _marked(api_client, budget, owner=api_client.test_user.id)
        await _seen(api_client, budget, item, "250")
        mine = (await _item(api_client, budget, item))["mark"]
        assert (mine["reached"], mine["for_viewer"]) == (True, True)
        with as_user(sam):
            theirs = (await _item(api_client, budget, item))["mark"]
        # The fact is the same for both; only whose business it is differs.
        assert (theirs["reached"], theirs["for_viewer"]) == (True, False)

    async def test_every_answer_that_serves_an_item_carries_it(self, api_client, budget):
        item = await _marked(api_client, budget)
        r = await api_client.patch(f"{_url(budget)}/{item['id']}", json={"notes": "Enamel"})
        assert r.json()["mark"]["for_viewer"] is True


class TestWhereAPercentMarkStarts:
    async def test_from_the_latest_price_seen(self, api_client, budget):
        """Down 20% is down from what it costs now — the price last seen,
        not the price typed when the item was added."""
        item = await _add(api_client, budget, category_id=str(budget.hobbies.id))
        await _seen(api_client, budget, item, "250")
        r = await api_client.patch(
            f"{_url(budget)}/{item['id']}", json={"mark_kind": "drop_pct", "mark_value": "20"}
        )
        assert r.json()["mark_from"] == 250

    async def test_from_the_item_price_while_nothing_has_been_seen(self, api_client, budget):
        item = await _add(
            api_client,
            budget,
            category_id=str(budget.hobbies.id),
            mark_kind="drop_pct",
            mark_value="20",
            price="300",
        )
        assert item["mark_from"] == 300

    async def test_a_changed_percentage_starts_again_from_the_latest(self, api_client, budget):
        item = await _add(
            api_client,
            budget,
            category_id=str(budget.hobbies.id),
            mark_kind="drop_pct",
            mark_value="20",
        )
        await _seen(api_client, budget, item, "260")
        r = await api_client.patch(f"{_url(budget)}/{item['id']}", json={"mark_value": "10"})
        assert r.json()["mark_from"] == 260
        # Reached at 10% off 260 = 234.
        await _seen(api_client, budget, item, "234")
        assert (await _item(api_client, budget, item))["mark"]["reached"] is True


class TestTheDot:
    async def test_a_household_item_lights_it_for_everyone_and_each_clears_their_own(
        self, api_client, budget, sam
    ):
        """Opening a household item clears the opener's dot only: one stamp
        on the item used to clear Sam's when Jane looked."""
        item = await _marked(api_client, budget)
        assert await _dot(api_client, budget) is False
        await _seen(api_client, budget, item, "275")
        assert await _dot(api_client, budget) is True
        with as_user(sam):
            assert await _dot(api_client, budget) is True

        r = await api_client.post(f"{_url(budget)}/{item['id']}/noticed")
        assert r.status_code == 204
        assert await _dot(api_client, budget) is False
        with as_user(sam):
            assert await _dot(api_client, budget) is True, "Sam has not looked yet"
            await api_client.post(f"{_url(budget)}/{item['id']}/noticed")
            assert await _dot(api_client, budget) is False

    async def test_someone_else_opening_your_item_leaves_your_dot(self, api_client, budget, sam):
        item = await _marked(api_client, budget, owner=api_client.test_user.id)
        await _seen(api_client, budget, item, "275")
        with as_user(sam):
            await api_client.post(f"{_url(budget)}/{item['id']}/noticed")
        assert await _dot(api_client, budget) is True

    async def test_one_persons_item_lights_it_for_them_alone(self, api_client, budget, sam):
        item = await _marked(api_client, budget, owner=api_client.test_user.id)
        await _seen(api_client, budget, item, "275")
        assert await _dot(api_client, budget) is True
        with as_user(sam):
            assert await _dot(api_client, budget) is False

    async def test_the_same_low_price_again_does_not_bring_it_back(self, api_client, budget):
        item = await _marked(api_client, budget)
        await _seen(api_client, budget, item, "275", day=SEEN - timedelta(days=1))
        await api_client.post(f"{_url(budget)}/{item['id']}/noticed")
        await _seen(api_client, budget, item, "275")
        assert await _dot(api_client, budget) is False

    async def test_back_above_and_down_again_is_news(self, api_client, budget):
        item = await _marked(api_client, budget)
        await _seen(api_client, budget, item, "275", day=SEEN - timedelta(days=2))
        await api_client.post(f"{_url(budget)}/{item['id']}/noticed")
        await _seen(api_client, budget, item, "299", day=SEEN - timedelta(days=1))
        assert await _dot(api_client, budget) is False
        await _seen(api_client, budget, item, "270")
        assert await _dot(api_client, budget) is True

    async def test_no_envelope_no_dot(self, api_client, budget):
        item = await _add(api_client, budget, owner_user_id=None)
        r = await api_client.patch(
            f"{_url(budget)}/{item['id']}",
            json={"mark_kind": "at_or_under", "mark_value": "280"},
        )
        assert r.status_code == 200
        await _seen(api_client, budget, item, "100")
        assert await _dot(api_client, budget) is False

    async def test_funding_the_envelope_after_an_open_lights_it(
        self, api_client, budget, db_session
    ):
        """$450 seen, at or under $500, out of Hobbies holding $420: the
        price meets the mark but the envelope is short, so it is not
        reached. Opened then, the open used to be stamped — and funding
        Hobbies to $500 reaches the mark by that same, older reading, so the
        stamp already covered it and the dot never showed."""
        item = await _marked(api_client, budget, value="500")
        await _seen(api_client, budget, item, "450")
        assert await _dot(api_client, budget) is False
        r = await api_client.post(
            f"{_url(budget)}/{item['id']}/noticed", params={"today": TODAY.isoformat()}
        )
        assert r.status_code == 204

        hobbies = await db_session.scalar(
            select(BudgetAssignment).where(BudgetAssignment.category_id == budget.hobbies.id)
        )
        hobbies.assigned = Decimal("500.00")
        await db_session.flush()
        assert (await _item(api_client, budget, item))["mark"]["reached"] is True
        assert await _dot(api_client, budget) is True

    async def test_an_open_while_it_is_reached_still_clears_it(self, api_client, budget):
        item = await _marked(api_client, budget)
        await _seen(api_client, budget, item, "275")
        await api_client.post(
            f"{_url(budget)}/{item['id']}/noticed", params={"today": TODAY.isoformat()}
        )
        assert await _dot(api_client, budget) is False

    async def test_an_item_no_longer_wanted_never_shows_it(self, api_client, budget):
        item = await _marked(api_client, budget)
        await _seen(api_client, budget, item, "275")
        r = await api_client.post(
            f"{_url(budget)}/{item['id']}/let-go", json={"client_today": TODAY.isoformat()}
        )
        assert r.status_code == 200
        assert await _dot(api_client, budget) is False


class TestAMarkNeedsAnEnvelope:
    """A mark is reached when the price meets it AND the envelope holds the
    price, so with no envelope it never can be. The server keeps none on an
    item without an envelope, whichever path saved it."""

    async def test_an_add_with_a_mark_and_no_envelope_keeps_none(self, api_client, budget):
        made = await _add(api_client, budget, mark_kind="drop_pct", mark_value="20")
        assert (made["mark_kind"], made["mark_value"], made["mark_from"]) == ("none", None, None)

    async def test_a_mark_set_on_an_item_with_no_envelope_is_not_kept(self, api_client, budget):
        made = await _add(api_client, budget)
        r = await api_client.patch(
            f"{_url(budget)}/{made['id']}", json={"mark_kind": "at_or_under", "mark_value": "280"}
        )
        assert r.status_code == 200, r.text
        assert (r.json()["mark_kind"], r.json()["mark_value"]) == ("none", None)

    async def test_clearing_the_envelope_clears_the_mark_and_undo_brings_both_back(
        self, api_client, budget
    ):
        item = await _add(
            api_client,
            budget,
            category_id=str(budget.hobbies.id),
            mark_kind="drop_pct",
            mark_value="20",
        )
        assert (item["mark_kind"], item["mark_from"]) == ("drop_pct", 300)
        r = await api_client.patch(f"{_url(budget)}/{item['id']}", json={"category_id": None})
        assert r.status_code == 200, r.text
        cleared = r.json()
        assert cleared["envelope"] is None
        assert (cleared["mark_kind"], cleared["mark_value"], cleared["mark_from"]) == (
            "none",
            None,
            None,
        )

        # One record: ⌘Z puts the envelope and the mark back together.
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.status_code == 200, r.text
        back = await _item(api_client, budget, item)
        assert back["envelope"]["category_id"] == str(budget.hobbies.id)
        assert (back["mark_kind"], back["mark_value"], back["mark_from"]) == ("drop_pct", 20, 300)


class TestTheWatchsDates:
    async def test_a_cadence_set_on_an_add_is_first_due_tomorrow(self, api_client, budget):
        made = await _add(api_client, budget, check_cadence="weekly")
        tomorrow = today_server_local() + timedelta(days=1)
        assert made["next_check_on"] == tomorrow.isoformat()

    async def test_changing_it_restarts_from_tomorrow_and_off_clears_it(self, api_client, budget):
        made = await _add(api_client, budget)
        assert made["next_check_on"] is None
        url = f"{_url(budget)}/{made['id']}"
        r = await api_client.patch(url, json={"check_cadence": "monthly"})
        assert r.json()["next_check_on"] == (today_server_local() + timedelta(days=1)).isoformat()
        r = await api_client.patch(url, json={"check_cadence": "off"})
        assert r.json()["next_check_on"] is None

    async def test_an_edit_that_leaves_the_cadence_leaves_the_date(
        self, api_client, budget, db_session
    ):
        made = await _add(api_client, budget, check_cadence="daily")
        r = await api_client.patch(f"{_url(budget)}/{made['id']}", json={"name": "Kettle"})
        assert r.json()["next_check_on"] == made["next_check_on"]

    async def test_the_list_says_whether_pages_are_read_at_all(self, api_client, budget):
        assert (await _list(api_client, budget))["reads_links"] is False
        r = await api_client.put(f"/api/v1/settings/{web.SETTING_ENABLED}", json={"value": "true"})
        assert r.status_code == 200
        assert (await _list(api_client, budget))["reads_links"] is True


class TestPriceNow:
    """One price now on every path: the latest price seen, else the price
    typed. A card at $300 beside "At your mark" for a $275 reading was the
    list contradicting itself."""

    async def test_a_price_seen_is_the_price_now_everywhere(self, api_client, budget):
        oven = await _marked(api_client, budget)
        assert (oven["price"], oven["price_now"]) == (300, 300)
        await _seen(api_client, budget, oven, "275")

        served = await _item(api_client, budget, oven)
        # The typed price is kept as typed; the price now moved.
        assert (served["price"], served["price_now"]) == (300, 275)
        figures = (await _list(api_client, budget))["figures"]
        assert figures["waiting"]["total"] == 275

        report = await api_client.get(
            f"/api/v1/{budget.id}/reports/wishlist", params={"client_today": TODAY.isoformat()}
        )
        assert report.json()["figures"]["waiting"]["total"] == 275

    async def test_letting_it_go_counts_the_price_now_as_not_spent(self, api_client, budget):
        oven = await _marked(api_client, budget)
        await _seen(api_client, budget, oven, "275")
        r = await api_client.post(
            f"{_url(budget)}/{oven['id']}/let-go", json={"client_today": TODAY.isoformat()}
        )
        assert r.status_code == 200, r.text
        assert (await _list(api_client, budget))["figures"]["not_spent_total"] == 275

    async def test_a_priority_shares_at_its_price_now(self, api_client, budget):
        """ "the stove would leave $301 of the tent's $389": the tent's price
        is its price now, and so is what the stove would take."""
        tent = await _add(
            api_client,
            budget,
            name="Tent",
            price="429",
            category_id=str(budget.hobbies.id),
            is_priority=True,
        )
        await _seen(api_client, budget, tent, "389")
        stove = await _add(
            api_client, budget, name="Camp stove", price="130", category_id=str(budget.hobbies.id)
        )
        await _seen(api_client, budget, stove, "119")
        share = (await _item(api_client, budget, stove))["priority_share"]
        assert (share["price"], share["available"], share["left_after"]) == (389, 420, 301)
