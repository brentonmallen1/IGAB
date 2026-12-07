"""The daily price watch: reading the pages of wishes whose price is checked
on a schedule.

Every item still wanted, with a link and a cadence, and due today or earlier
(`price_checks.due_for_check`) is read through `price_checks.check_price` —
the very path "Check now" takes, so a scheduled reading is the same reading,
kept by the item's link, clearing or keeping the same error, and moving the
item's next check the same way.

"Today" is the server's own day (`today_server_local`): the cron fires in
`TZ`, and the dates the watch compares were written on that clock.

Manners, because these are someone else's servers:

- a couple of pages at a time (`CONCURRENCY`), never the whole list at once;
- at most `PER_RUN` pages a run — the rest are still due tomorrow;
- a pause between two pages of one site (`HOST_GAP_S`), whatever the
  concurrency;
- and nothing at all while link reading is switched off. That is a setting
  the household chose, not a failure, so nothing is written on any item and
  no date moves: the items say checks need it (`reads_links`).

A run reads under one session, with the pages loaded concurrently and the
database visited one item at a time (`db`): each item's writes are
committed on their own, so one item's failure costs only that item.
"""

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from datetime import date
from urllib.parse import urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Budget, WishlistItem
from igab.guide.wishlist_service import wishlist_enabled
from igab.repositories.settings_repo import SettingsRepository
from igab.services import web_reader
from igab.services.price_checks import (
    ReaderFor,
    ReadingOff,
    check_price,
    due_for_check,
    record_failure,
)
from igab.services.settings_service import SettingsService

logger = logging.getLogger(__name__)

#: Pages read at once.
CONCURRENCY = 2
#: Pages read in one run at most. The longest-overdue go first; the rest are
#: still due tomorrow.
PER_RUN = 40
#: Seconds between two reads of one site in a run.
HOST_GAP_S = 5.0

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass
class WatchRun:
    """What a run did, for the log and for tests."""

    read: int = 0
    failed: int = 0
    #: Set when the run did nothing because link reading is off.
    reading_off: bool = False
    checked: list[uuid.UUID] = field(default_factory=list)


class HostPacer:
    """A pause between two reads of one site, however many run at once."""

    def __init__(
        self,
        gap: float,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self.gap = gap
        self.clock = clock
        self.sleep = sleep
        self._last: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    async def wait(self, url: str) -> None:
        host = (urlsplit(url).hostname or "").lower().removeprefix("www.")
        lock = self._locks.setdefault(host, asyncio.Lock())
        async with lock:
            last = self._last.get(host)
            if last is not None:
                left = last + self.gap - self.clock()
                if left > 0:
                    await self.sleep(left)
            self._last[host] = self.clock()


async def _due(session: AsyncSession, today: date) -> list[uuid.UUID]:
    """The items due today, longest-overdue first, in budgets whose wishlist
    is switched on, at most `PER_RUN`."""
    budgets = [
        b
        for b in (await session.execute(select(Budget.id).order_by(Budget.id))).scalars()
        if await wishlist_enabled(session, b)
    ]
    if not budgets:
        return []
    rows = await session.execute(
        select(WishlistItem.id)
        .where(WishlistItem.budget_id.in_(budgets), due_for_check(today))
        .order_by(
            WishlistItem.next_check_on.asc().nulls_first(),
            WishlistItem.created_at,
            WishlistItem.id,
        )
        .limit(PER_RUN)
    )
    return list(rows.scalars())


async def run_price_watch(
    today: date,
    *,
    session_factory: SessionFactory,
    reader_for: ReaderFor = web_reader.reader_of_saved,
    host_gap: float = HOST_GAP_S,
    concurrency: int = CONCURRENCY,
) -> WatchRun:
    """Read every item due on `today`, a few at a time."""
    run = WatchRun()
    async with session_factory() as session:
        settings = SettingsService(SettingsRepository(session))
        if not await web_reader.reads_links(settings):
            run.reading_off = True
            return run
        due = await _due(session, today)
        if not due:
            return run

        db = asyncio.Lock()
        gate = asyncio.Semaphore(max(1, concurrency))
        pacer = HostPacer(host_gap)
        stop = asyncio.Event()

        async def one(item_id: uuid.UUID) -> None:
            async with gate:
                if stop.is_set():
                    return
                async with db:
                    item = await session.get(WishlistItem, item_id, populate_existing=True)
                    # Edited since the list was drawn up: bought, let go,
                    # deleted, unlinked or switched off — no longer due.
                    still = await session.scalar(
                        select(WishlistItem.id).where(
                            WishlistItem.id == item_id, due_for_check(today)
                        )
                    )
                if item is None or still is None:
                    return
                try:
                    result = await check_price(
                        session,
                        settings,
                        item,
                        today=today,
                        user_id=None,
                        reader_for=reader_for,
                        db=db,
                        before_read=pacer.wait,
                    )
                except ReadingOff:
                    # Switched off mid-run: the rest wait for it to come back.
                    run.reading_off = True
                    stop.set()
                    return
                except Exception:
                    logger.exception("price watch: checking wish %s failed", item_id)
                    async with db:
                        await session.rollback()
                        # A failure is written and the next check still
                        # moves, whatever the failure was.
                        try:
                            await record_failure(session, item_id, today=today)
                        except Exception:
                            await session.rollback()
                            logger.exception("price watch: recording wish %s failed", item_id)
                    run.failed += 1
                    return
                run.checked.append(item_id)
                if result.reading is not None:
                    run.read += 1
                else:
                    run.failed += 1
                    logger.info("price watch: wish %s: %s", item_id, result.error)

        await asyncio.gather(*(one(i) for i in due))
    if run.read or run.failed:
        logger.info("price watch: read %d page(s), %d could not be read", run.read, run.failed)
    return run


async def run_scheduled_price_watch() -> WatchRun:
    """The scheduler's entry: today in the server's own day, real sessions."""
    from igab.db.session import AsyncSessionLocal
    from igab.utils.clock import today_server_local

    return await run_price_watch(today_server_local(), session_factory=AsyncSessionLocal)
