"""Prices entered by hand: a reading of the wish, beside what its page said.

One history either way. The trail on the wish, the readings list and the
chat all read `PageSnapshotService.for_wishes`, so a price seen in a shop
moves the card exactly as a page's reading would.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.ai import web
from igab.config import settings as app_settings
from igab.db.models import PageSnapshot
from igab.services.page_loaders import Loaded
from igab.services.page_snapshots import NOTE_MAX, PageSnapshotService

from .factories import create_budget
from .test_ai_web_api import DESK, PAGE
from .test_page_readings import TODAY, _items, _wish


@pytest.fixture(autouse=True)
def pictures_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))
    return tmp_path


def _add(api_client, budget, wish, price="349", day=TODAY, note=None, today=TODAY):
    body = {"price": price, "seen_on": day.isoformat(), "client_today": today.isoformat()}
    if note is not None:
        body["note"] = note
    return api_client.post(f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices", json=body)


def _listed(api_client, budget, wish):
    return api_client.get(f"/api/v1/{budget.id}/wishlist/{wish['id']}/readings")


async def _page_reading(db_session, budget, price: float, url: str = DESK):
    page = {"title": "Oak standing desk", "price": price, "currency": "USD"}
    snapshot = await PageSnapshotService(db_session).record(
        budget.id, url, page, Loaded(PAGE, url, "direct"), source="check"
    )
    await db_session.flush()
    return snapshot


class TestAdding:
    async def test_a_wish_with_no_link_gets_a_price_and_a_trail(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, "349.50", TODAY - timedelta(days=3), "In store")
        assert r.status_code == 201, r.text
        out = r.json()
        assert (out["source"], out["price"], out["currency"], out["note"]) == (
            "hand",
            349.5,
            "USD",
            "In store",
        )
        assert out["url"] is None and out["via"] is None and out["user_name"]
        (item,) = await _items(api_client, budget)
        assert item["price_seen"]["price"] == 349.5

    async def test_it_is_dated_the_day_chosen(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        await _add(api_client, budget, wish, day=date(2026, 9, 2))
        (row,) = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert row.seen_at.date() == date(2026, 9, 2)
        assert row.user_id == api_client.test_user.id

    async def test_merged_with_the_pages_readings_by_date(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        await _page_reading(db_session, budget, 380.0)  # read now: newest
        await _add(api_client, budget, wish, "360", TODAY - timedelta(days=30))
        listed = (await _listed(api_client, budget, wish)).json()
        assert [(r["source"], r["price"]) for r in listed] == [("check", 380.0), ("hand", 360.0)]
        (item,) = await _items(api_client, budget)
        seen = item["price_seen"]
        assert (seen["price"], seen["earlier"]["price"], seen["readings"]) == (380.0, 360.0, 2)

    async def test_it_stays_with_its_own_wish_when_two_share_a_link(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        mine = await _wish(api_client, budget)
        other = await _wish(api_client, budget, name="Second desk")
        await _page_reading(db_session, budget, 380.0)
        await _add(api_client, budget, mine, "300")
        assert len((await _listed(api_client, budget, mine)).json()) == 2
        theirs = (await _listed(api_client, budget, other)).json()
        assert [r["source"] for r in theirs] == ["check"]

    @pytest.mark.parametrize(
        ("price", "day", "status"),
        [
            ("0", TODAY, 422),
            ("-5", TODAY, 422),
            ("349", TODAY + timedelta(days=1), 422),
        ],
    )
    async def test_refused(self, api_client, db_session, price, day, status):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, price, day)
        assert r.status_code == status, r.text
        assert (await db_session.execute(select(PageSnapshot))).scalars().all() == []

    async def test_a_note_too_long_is_refused(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, note="x" * (NOTE_MAX + 1))
        assert r.status_code == 422

    async def test_the_persons_today_not_the_servers(self, api_client, db_session):
        """West of UTC in the evening the server is already on tomorrow; the
        day the person chose is checked against their own today."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, day=TODAY, today=TODAY - timedelta(days=1))
        assert r.status_code == 422

    async def test_not_on_another_budgets_wish(self, api_client, db_session):
        mine = await create_budget(db_session, api_client.test_user)
        other = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, mine, url=None)
        r = await _add(api_client, other, wish)
        assert r.status_code == 404


class TestRemoving:
    async def test_a_hand_entered_price_can_be_removed(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        added = (await _add(api_client, budget, wish)).json()
        r = await api_client.delete(
            f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices/{added['id']}"
        )
        assert r.status_code == 204
        assert (await _listed(api_client, budget, wish)).json() == []

    async def test_a_pages_reading_cannot(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        reading = await _page_reading(db_session, budget, 380.0)
        r = await api_client.delete(
            f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices/{reading.id}"
        )
        assert r.status_code == 409
        assert len((await _listed(api_client, budget, wish)).json()) == 1

    async def test_not_through_another_wish(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        other = await _wish(api_client, budget, url=None, name="Lamp")
        added = (await _add(api_client, budget, wish)).json()
        r = await api_client.delete(
            f"/api/v1/{budget.id}/wishlist/{other['id']}/prices/{added['id']}"
        )
        assert r.status_code == 404

    async def test_deleting_the_wish_keeps_its_prices_for_undo(self, api_client, db_session):
        """A wish is deleted softly so undo can bring it back; its prices stay
        with it rather than coming back missing. The row's cascade only fires
        if the wish row itself is ever removed."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        await _add(api_client, budget, wish)
        r = await api_client.delete(
            f"/api/v1/{budget.id}/wishlist/{wish['id']}?today={TODAY.isoformat()}"
        )
        assert r.status_code in (200, 204), r.text
        assert len((await db_session.execute(select(PageSnapshot))).scalars().all()) == 1


class TestKeeping:
    async def test_the_reading_cap_never_drops_a_hand_entered_price(
        self, api_client, db_session, monkeypatch
    ):
        monkeypatch.setattr(web, "SNAPSHOTS_KEPT", 2)
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        await _add(api_client, budget, wish, "300", TODAY - timedelta(days=60))
        for price in (380.0, 370.0, 360.0):
            await _page_reading(db_session, budget, price)
        rows = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert sorted(r.source for r in rows) == ["check", "check", "hand"]
        assert {r.price for r in rows if r.source == "hand"} == {Decimal("300.0000")}
