"""Prices entered by hand: a reading of the wish, beside what its page said.

One history either way. The trail on the wish, the readings list and the
chat all read `PageSnapshotService.for_wishes`, so a price seen in a shop
moves the card exactly as a page's reading would. The day chosen is kept as
a date and shown as is; it sorts among the page's readings by the person's
own day, the later entry winning a tie.
"""

from datetime import UTC, datetime, time, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import select, update

from igab.ai import web
from igab.config import settings as app_settings
from igab.db.models import PageSnapshot
from igab.domain.price_seen import NOTE_MAX
from igab.services.page_loaders import Loaded
from igab.services.page_snapshots import PageSnapshotService
from igab.utils.clock import today_utc

from .factories import create_budget
from .test_ai_web_api import DESK, PAGE
from .test_page_readings import _items, _wish

#: The server's own date: `client_today` is only trusted within a day of it.
TODAY = today_utc()


@pytest.fixture(autouse=True)
def pictures_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))
    return tmp_path


def _add(api_client, budget, wish, price="349", day=TODAY, note=None, today=TODAY, offset=0):
    body = {
        "price": price,
        "seen_on": day.isoformat(),
        "client_today": today.isoformat(),
        "client_utc_offset": offset,
    }
    if note is not None:
        body["note"] = note
    return api_client.post(f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices", json=body)


def _listed(api_client, budget, wish):
    return api_client.get(f"/api/v1/{budget.id}/wishlist/{wish['id']}/readings")


async def _page_reading(db_session, budget, price: float, url: str = DESK, at=None):
    page = {"title": "Oak standing desk", "price": price, "currency": "USD"}
    snapshot = await PageSnapshotService(db_session).record(
        budget.id, url, page, Loaded(PAGE, url, "direct"), source="check"
    )
    if at is not None:
        await db_session.execute(
            update(PageSnapshot).where(PageSnapshot.id == snapshot.id).values(seen_at=at)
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
        seen = item["price_seen"]
        assert (seen["price"], seen["source"], seen["note"]) == (349.5, "hand", "In store")

    async def test_the_day_chosen_is_kept_as_that_day(self, api_client, db_session):
        """Far east of UTC, a timestamp for the day would show as the next day;
        the day itself is what is served."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        day = TODAY - timedelta(days=5)
        r = await _add(api_client, budget, wish, day=day, offset=13 * 60)
        assert r.json()["seen_on"] == day.isoformat()
        (row,) = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert row.seen_on == day and row.user_id == api_client.test_user.id
        (item,) = await _items(api_client, budget)
        assert item["price_seen"]["seen_on"] == day.isoformat()

    async def test_merged_with_the_pages_readings_by_day(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        await _page_reading(db_session, budget, 380.0)  # read now: newest
        await _add(api_client, budget, wish, "360", TODAY - timedelta(days=30))
        listed = (await _listed(api_client, budget, wish)).json()
        assert [(r["source"], r["price"]) for r in listed] == [("check", 380.0), ("hand", 360.0)]
        (item,) = await _items(api_client, budget)
        seen = item["price_seen"]
        assert (seen["price"], seen["earlier"]["price"], seen["readings"]) == (380.0, 360.0, 2)

    async def test_on_the_same_day_the_later_entry_wins(self, api_client, db_session):
        """An evening page reading in California is the next day in UTC. A
        price entered afterwards for that same local day must still come
        after it — it was entered later — where midday UTC put it before."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        day = TODAY - timedelta(days=2)
        pacific = timezone(timedelta(hours=-8))
        evening = datetime.combine(day, time(20), tzinfo=pacific).astimezone(UTC)
        await _page_reading(db_session, budget, 380.0, at=evening)
        await _add(api_client, budget, wish, "350", day, offset=-8 * 60)
        listed = (await _listed(api_client, budget, wish)).json()
        assert [r["source"] for r in listed] == ["hand", "check"]
        (item,) = await _items(api_client, budget)
        assert item["price_seen"]["price"] == 350.0

    async def test_one_for_today_comes_after_a_reading_earlier_today(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        await _page_reading(db_session, budget, 380.0)
        await _add(api_client, budget, wish, "350", TODAY)
        listed = (await _listed(api_client, budget, wish)).json()
        assert [r["source"] for r in listed] == ["hand", "check"]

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
        ("price", "day"),
        [
            ("0", TODAY),
            ("-5", TODAY),
            ("349", TODAY + timedelta(days=1)),
        ],
    )
    async def test_refused(self, api_client, db_session, price, day):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, price, day)
        assert r.status_code == 422, r.text
        assert (await db_session.execute(select(PageSnapshot))).scalars().all() == []

    async def test_a_note_is_trimmed_before_its_length_is_checked(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        padded = "  " + "x" * NOTE_MAX + "  "
        r = await _add(api_client, budget, wish, note=padded)
        assert r.status_code == 201, r.text
        assert r.json()["note"] == "x" * NOTE_MAX
        r = await _add(api_client, budget, wish, note="x" * (NOTE_MAX + 1))
        assert r.status_code == 422
        assert str(NOTE_MAX) in r.json()["detail"]

    async def test_the_note_limit_is_served_for_the_form(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        r = await api_client.get(f"/api/v1/{budget.id}/wishlist")
        assert r.json()["limits"]["max_price_note"] == NOTE_MAX

    async def test_the_persons_today_not_the_servers(self, api_client, db_session):
        """West of UTC in the evening the server is already on tomorrow; the
        day the person chose is checked against their own today."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        r = await _add(api_client, budget, wish, day=TODAY, today=TODAY - timedelta(days=1))
        assert r.status_code == 422

    async def test_a_today_far_from_the_servers_is_not_believed(self, api_client, db_session):
        """Within a day of the server's date is every timezone; past that, a
        caller naming its own today could enter next month's price."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        ahead = TODAY + timedelta(days=10)
        r = await _add(api_client, budget, wish, day=ahead - timedelta(days=1), today=ahead)
        assert r.status_code == 422

    async def test_not_on_another_budgets_wish(self, api_client, db_session):
        mine = await create_budget(db_session, api_client.test_user)
        other = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, mine, url=None)
        r = await _add(api_client, other, wish)
        assert r.status_code == 404


class TestRemoving:
    def _remove(self, api_client, budget, wish, reading_id):
        return api_client.delete(f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices/{reading_id}")

    async def test_a_hand_entered_price_can_be_removed(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        added = (await _add(api_client, budget, wish)).json()
        r = await self._remove(api_client, budget, wish, added["id"])
        assert r.status_code == 200
        assert r.json()["change_id"]
        assert (await _listed(api_client, budget, wish)).json() == []

    async def test_removing_undoes_and_redoes(self, api_client, db_session):
        """The toast's Undo puts the same price back — its day, its note, who
        entered it, its place among the readings — and redo takes it again."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        added = (await _add(api_client, budget, wish, note="in store")).json()
        change = (await self._remove(api_client, budget, wish, added["id"])).json()["change_id"]

        r = await api_client.post(f"/api/v1/{budget.id}/changes/{change}/undo")
        assert r.status_code == 200, r.text
        [back] = (await _listed(api_client, budget, wish)).json()
        assert back == added

        r = await api_client.post(f"/api/v1/{budget.id}/changes/redo")
        assert r.status_code == 200, r.text
        assert (await _listed(api_client, budget, wish)).json() == []

    async def test_two_prices_on_one_past_day_each_undo(self, api_client, db_session):
        """Both sort at the end of that day, so they share a `seen_at`; that
        must not read as one having taken the other's place."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        day = TODAY - timedelta(days=5)
        first = (await _add(api_client, budget, wish, "10", day)).json()
        await _add(api_client, budget, wish, "12", day)
        change = (await self._remove(api_client, budget, wish, first["id"])).json()["change_id"]
        r = await api_client.post(f"/api/v1/{budget.id}/changes/{change}/undo")
        assert r.status_code == 200, r.text
        assert len((await _listed(api_client, budget, wish)).json()) == 2
        r = await api_client.post(f"/api/v1/{budget.id}/changes/redo")
        assert r.status_code == 200, r.text
        assert len((await _listed(api_client, budget, wish)).json()) == 1
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.status_code == 200, r.text
        assert len((await _listed(api_client, budget, wish)).json()) == 2

    async def test_adding_undoes(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        await _add(api_client, budget, wish)
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.status_code == 200, r.text
        assert (await _listed(api_client, budget, wish)).json() == []

    async def test_its_own_pages_reading_cannot(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        reading = await _page_reading(db_session, budget, 380.0)
        r = await self._remove(api_client, budget, wish, reading.id)
        assert r.status_code == 409
        assert len((await _listed(api_client, budget, wish)).json()) == 1

    async def test_another_wishs_price_is_not_found(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        other = await _wish(api_client, budget, url=None, name="Lamp")
        added = (await _add(api_client, budget, wish)).json()
        r = await self._remove(api_client, budget, other, added["id"])
        assert r.status_code == 404

    async def test_another_links_reading_is_not_found(self, api_client, db_session):
        """Not "cannot be removed": through this wish it is nothing at all."""
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, url=None)
        reading = await _page_reading(db_session, budget, 380.0)
        r = await self._remove(api_client, budget, wish, reading.id)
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
