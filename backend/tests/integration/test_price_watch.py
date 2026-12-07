"""The daily price watch (`tasks/price_watch.py`), with a pretend web.

The watch reads a wish's page through the very function "Check now" uses
(`price_checks.check_price`), so these cover what is the watch's alone:
which items are due, how the next check moves, what a failure leaves on the
item, that nothing at all happens while link reading is off, and that it
reads a couple of pages at a time and no more.
"""

import asyncio
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy import select

from igab.ai import web
from igab.config import settings as app_settings
from igab.db.models import PageSnapshot, WishlistItem
from igab.repositories.settings_repo import SettingsRepository
from igab.services.page_loaders import Loaded
from igab.services.page_snapshots import PageSnapshotService
from igab.services.price_checks import CHECK_FAILED, ERROR_MAX
from igab.services.settings_service import SettingsService
from igab.tasks import price_watch
from igab.tasks.price_watch import HostPacer, run_price_watch

from .factories import create_budget

TODAY = date(2026, 12, 6)
TENT = "https://trailhead.example/tents/two-person"
STOVE = "https://campcraft.example/stoves/compact"
KETTLE = "https://campcraft.example/kettles/steel"


@pytest.fixture(autouse=True)
def pictures_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))


class _NoRollback:
    """The test's session with `rollback` neutered: the watch rolls back a
    failed item on its own, which here would take the test's outer
    transaction with it (see test_snapshot_job)."""

    def __init__(self, session):
        self._session = session

    def __getattr__(self, name):
        return getattr(self._session, name)

    async def rollback(self):
        return None


def _factory(session):
    wrapped = _NoRollback(session)

    class _Ctx:
        async def __aenter__(self):
            return wrapped

        async def __aexit__(self, *exc):
            return False

    return lambda: _Ctx()


class FakeWeb:
    """Pages by URL: a price, or a reason the page could not be read. Counts
    how many pages are being read at once."""

    def __init__(self) -> None:
        self.prices: dict[str, Decimal | str] = {}
        self.visited: list[str] = []
        self.now = 0
        self.most = 0

    async def reader_for(self, settings, url):
        return self

    async def visit(self, url: str) -> tuple[dict[str, Any], Loaded]:
        self.visited.append(url)
        self.now += 1
        self.most = max(self.most, self.now)
        try:
            await asyncio.sleep(0.01)
            answer = self.prices.get(url, Decimal("100"))
            if isinstance(answer, str):
                raise web.Refused(answer)
            page = {"title": "A page", "price": float(answer), "currency": "USD"}
            return page, Loaded("<html></html>", url, "direct")
        finally:
            self.now -= 1


async def _reading_on(db_session, on: bool = True) -> None:
    await SettingsService(SettingsRepository(db_session)).set(
        web.SETTING_ENABLED, "true" if on else "false"
    )
    await db_session.commit()


async def _wish(db_session, budget, url: str | None = TENT, **fields) -> WishlistItem:
    fields.setdefault("check_cadence", "weekly")
    fields.setdefault("next_check_on", TODAY)
    item = WishlistItem(
        budget_id=budget.id,
        name=fields.pop("name", "Two-person tent"),
        url=url,
        price=Decimal("120"),
        status=fields.pop("status", "wanted"),
        added_on=TODAY - timedelta(days=40),
        **fields,
    )
    db_session.add(item)
    await db_session.flush()
    return item


async def _run(db_session, net: FakeWeb, today: date = TODAY, **kw):
    return await run_price_watch(
        today, session_factory=_factory(db_session), reader_for=net.reader_for, host_gap=0, **kw
    )


async def _fresh(db_session, item) -> WishlistItem:
    await db_session.refresh(item)
    return item


@pytest.fixture
async def budget(api_client, db_session):
    return await create_budget(db_session, api_client.test_user)


class TestWhatIsDue:
    async def test_due_today_or_earlier_is_read_and_later_is_not(self, db_session, budget):
        await _reading_on(db_session)
        today = await _wish(db_session, budget, TENT, next_check_on=TODAY)
        overdue = await _wish(db_session, budget, STOVE, next_check_on=TODAY - timedelta(days=9))
        later = await _wish(db_session, budget, KETTLE, next_check_on=TODAY + timedelta(days=1))
        net = FakeWeb()
        run = await _run(db_session, net)
        assert sorted(run.checked) == sorted([today.id, overdue.id])
        assert later.id not in run.checked
        assert sorted(net.visited) == sorted([TENT, STOVE])

    async def test_a_cadence_with_no_date_is_due(self, db_session, budget):
        """The date is the watch's own bookkeeping, which ⌘Z on a cadence
        change does not restore: an item that should be watched is never
        silently not."""
        await _reading_on(db_session)
        item = await _wish(db_session, budget, next_check_on=None)
        run = await _run(db_session, FakeWeb())
        assert run.checked == [item.id]

    @pytest.mark.parametrize(
        "fields",
        [
            {"status": "bought"},
            {"status": "let_go"},
            {"is_deleted": True},
            {"check_cadence": "off"},
        ],
        ids=["bought", "let-go", "deleted", "cadence-off"],
    )
    async def test_not_these(self, db_session, budget, fields):
        await _reading_on(db_session)
        await _wish(db_session, budget, **fields)
        net = FakeWeb()
        run = await _run(db_session, net)
        assert (run.checked, net.visited) == ([], [])

    async def test_not_an_item_with_no_link(self, db_session, budget):
        await _reading_on(db_session)
        await _wish(db_session, budget, url=None)
        net = FakeWeb()
        assert (await _run(db_session, net)).checked == []

    async def test_not_while_the_wishlist_is_switched_off(self, api_client, db_session, budget):
        await _reading_on(db_session)
        await _wish(db_session, budget)
        r = await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        assert r.status_code == 200
        net = FakeWeb()
        assert (await _run(db_session, net)).checked == []

    async def test_at_most_a_runs_worth_longest_overdue_first(
        self, db_session, budget, monkeypatch
    ):
        monkeypatch.setattr(price_watch, "PER_RUN", 2)
        await _reading_on(db_session)
        oldest = await _wish(db_session, budget, TENT, next_check_on=TODAY - timedelta(days=5))
        older = await _wish(db_session, budget, STOVE, next_check_on=TODAY - timedelta(days=2))
        await _wish(db_session, budget, KETTLE, next_check_on=TODAY)
        run = await _run(db_session, FakeWeb())
        assert sorted(run.checked) == sorted([oldest.id, older.id])


class TestAReading:
    async def test_it_is_kept_by_the_link_and_moves_the_next_check(self, db_session, budget):
        await _reading_on(db_session)
        item = await _wish(db_session, budget, last_check_error="It did not answer.")
        net = FakeWeb()
        net.prices[TENT] = Decimal("99.50")
        await _run(db_session, net)

        (kept,) = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert (kept.price, kept.source, kept.user_id, kept.url) == (
            Decimal("99.5000"),
            "check",
            None,
            TENT,
        )
        item = await _fresh(db_session, item)
        assert item.next_check_on == TODAY + timedelta(days=7)
        assert item.last_check_error is None

    @pytest.mark.parametrize(
        ("cadence", "today", "next_on"),
        [
            ("daily", date(2026, 12, 31), date(2027, 1, 1)),
            ("weekly", TODAY, TODAY + timedelta(days=7)),
            ("monthly", date(2027, 1, 31), date(2027, 2, 28)),
        ],
    )
    async def test_the_cadence_moves_it_on_from_the_day_it_ran(
        self, db_session, budget, cadence, today, next_on
    ):
        await _reading_on(db_session)
        item = await _wish(
            db_session, budget, check_cadence=cadence, next_check_on=today - timedelta(days=3)
        )
        await _run(db_session, FakeWeb(), today=today)
        assert (await _fresh(db_session, item)).next_check_on == next_on


class TestAFailure:
    async def test_the_reason_is_kept_and_the_next_check_still_moves(self, db_session, budget):
        await _reading_on(db_session)
        item = await _wish(db_session, budget)
        net = FakeWeb()
        net.prices[TENT] = "That page could not be loaded."
        run = await _run(db_session, net)
        assert (run.read, run.failed) == (0, 1)
        item = await _fresh(db_session, item)
        assert item.last_check_error == "That page could not be loaded."
        assert item.next_check_on == TODAY + timedelta(days=7)
        assert (await db_session.execute(select(PageSnapshot))).scalars().all() == []

    async def test_a_long_reason_is_cut_short(self, db_session, budget):
        await _reading_on(db_session)
        item = await _wish(db_session, budget)
        net = FakeWeb()
        net.prices[TENT] = "x" * 1000
        await _run(db_session, net)
        assert len((await _fresh(db_session, item)).last_check_error or "") == ERROR_MAX

    async def test_one_page_failing_does_not_stop_the_others(self, db_session, budget):
        await _reading_on(db_session)
        bad = await _wish(db_session, budget, TENT)
        good = await _wish(db_session, budget, STOVE)
        net = FakeWeb()
        net.prices[TENT] = "It did not answer."
        run = await _run(db_session, net)
        assert (run.read, run.failed) == (1, 1)
        assert (await _fresh(db_session, bad)).last_check_error == "It did not answer."
        assert (await _fresh(db_session, good)).last_check_error is None

    async def test_the_next_reading_clears_it(self, db_session, budget):
        await _reading_on(db_session)
        item = await _wish(db_session, budget)
        net = FakeWeb()
        net.prices[TENT] = "It did not answer."
        await _run(db_session, net)
        net.prices[TENT] = Decimal("90")
        await _run(db_session, net, today=TODAY + timedelta(days=7))
        assert (await _fresh(db_session, item)).last_check_error is None


class TestAFailureThatIsNotThePages:
    """Spec: a failure is written to last_check_error, and next_check_on
    still advances — not only the page refusing (`web.Refused`). Anything
    else used to be rolled back with nothing written, so the item was read
    again every run and said nothing about why."""

    async def test_a_loader_that_raises_is_written_and_moves_on(self, db_session, budget):
        await _reading_on(db_session)
        item = await _wish(db_session, budget, last_check_error=None)

        class Broken(FakeWeb):
            async def visit(self, url):
                raise RuntimeError("the loader fell over")

        run = await _run(db_session, Broken())
        assert (run.read, run.failed) == (0, 1)
        item = await _fresh(db_session, item)
        assert item.last_check_error == CHECK_FAILED
        assert item.next_check_on == TODAY + timedelta(days=7)

    async def test_a_recorder_that_raises_is_written_and_moves_on(
        self, db_session, budget, monkeypatch
    ):
        await _reading_on(db_session)
        item = await _wish(db_session, budget)

        async def broken(*args, **kwargs):
            raise RuntimeError("the reading could not be kept")

        monkeypatch.setattr(PageSnapshotService, "record", broken)
        run = await _run(db_session, FakeWeb())
        assert run.failed == 1
        item = await _fresh(db_session, item)
        assert item.last_check_error == CHECK_FAILED
        assert item.next_check_on == TODAY + timedelta(days=7)
        assert (await db_session.execute(select(PageSnapshot))).scalars().all() == []

    async def test_one_failing_so_does_not_stop_the_others(self, db_session, budget):
        await _reading_on(db_session)
        bad = await _wish(db_session, budget, TENT)
        good = await _wish(db_session, budget, STOVE)

        class HalfBroken(FakeWeb):
            async def visit(self, url):
                if url == TENT:
                    raise RuntimeError("the loader fell over")
                return await super().visit(url)

        run = await _run(db_session, HalfBroken())
        assert (run.read, run.failed) == (1, 1)
        assert (await _fresh(db_session, bad)).last_check_error == CHECK_FAILED
        assert (await _fresh(db_session, good)).last_check_error is None


class TestLinkReadingOff:
    async def test_nothing_is_read_and_nothing_moves(self, db_session, budget):
        await _reading_on(db_session, False)
        item = await _wish(db_session, budget, next_check_on=TODAY - timedelta(days=1))
        net = FakeWeb()
        run = await _run(db_session, net)
        assert run.reading_off and run.checked == [] and net.visited == []
        item = await _fresh(db_session, item)
        assert (item.next_check_on, item.last_check_error) == (TODAY - timedelta(days=1), None)

    async def test_switched_off_mid_run_the_rest_wait(self, db_session, budget):
        await _reading_on(db_session)
        await _wish(db_session, budget, TENT)
        waiting = await _wish(db_session, budget, STOVE)
        net = FakeWeb()

        async def off(settings, url):
            return None

        run = await run_price_watch(
            TODAY, session_factory=_factory(db_session), reader_for=off, host_gap=0
        )
        assert run.reading_off and run.checked == []
        assert (await _fresh(db_session, waiting)).next_check_on == TODAY
        assert net.visited == []


class TestManners:
    async def test_a_couple_of_pages_at_a_time(self, db_session, budget):
        await _reading_on(db_session)
        for n in range(6):
            await _wish(db_session, budget, f"https://shop{n}.example/item")
        net = FakeWeb()
        run = await _run(db_session, net, concurrency=2)
        assert run.read == 6
        assert net.most == 2

    async def test_a_pause_between_two_pages_of_one_site(self):
        clock = [0.0]
        slept: list[float] = []

        async def fake_sleep(seconds):
            slept.append(seconds)
            clock[0] += seconds

        pacer = HostPacer(5.0, clock=lambda: clock[0], sleep=fake_sleep)
        await pacer.wait(STOVE)
        await pacer.wait(TENT)  # another site: no wait
        clock[0] += 1.0
        await pacer.wait(KETTLE)  # the stove's site again, 1s later
        assert slept == [4.0]
