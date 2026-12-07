"""Reading a wish's page for its price: "Check now", and the daily price watch
(`tasks/price_watch.py`), through one function.

There is one way an item's page is read for its price — `check_price` — and
both callers go through it, so a check from the button and a check from the
schedule keep the same reading (`PageSnapshotService.record`, by the item's
link), clear or record the same error, and move the item's next check the
same way. Only the caller's surroundings differ: the button reads one page
for one person; the watch reads several, a couple at a time, and hands in a
lock so they take turns with the database (`db`) and a pause between two
pages of one shop (`before_read`).

The schedule's dates are the server's own day (`today_server_local`), the
clock the nightly jobs fire in: `next_check_on` is compared with it by the
watch, so whoever writes it must count from the same day.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager, nullcontext
from dataclasses import dataclass
from datetime import date
from typing import Any, Protocol

from sqlalchemy import or_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from igab.ai import web
from igab.db.models import PageSnapshot, WishlistItem
from igab.domain.exceptions import InvariantViolation
from igab.guide.wishlist import next_check_on
from igab.services import web_reader
from igab.services.page_loaders import COULD_NOT_LOAD, Loaded
from igab.services.page_snapshots import PageSnapshotService
from igab.services.settings_service import SettingsService

#: Said when a page is to be read while the household has link reading off:
#: by Check now, Fill from link and a picture from a link alike.
READING_OFF = "Reading links is switched off in System → AI."
#: Said when an item with no link is to be checked.
NO_LINK = "This wish has no link to read."
#: How much of a failed check's reason is kept on the item. The reasons are
#: `web.Refused`'s sentences, well under this; the cap is for the unexpected.
ERROR_MAX = 200
#: Kept on the item when a check failed for a reason that is not the page's
#: (`record_failure`): something went wrong on our side, and the item still
#: says its last check did not read the price.
CHECK_FAILED = "The price check could not be finished. It will try again."


class ReadingOff(InvariantViolation):
    """Link reading is switched off for the household: nothing is read, and
    nothing is recorded on the item — it is not the item's failure."""

    def __init__(self) -> None:
        super().__init__(READING_OFF)


class PageReader(Protocol):
    async def visit(self, url: str) -> tuple[dict[str, Any], Loaded]: ...


#: How a reader is found for one saved link: `web_reader.reader_of_saved`,
#: or a test's pretend one. None while link reading is off.
ReaderFor = Callable[[SettingsService, str], Awaitable[PageReader | None]]


@dataclass(frozen=True)
class CheckResult:
    """How one check went: the reading kept, or why the page could not be
    read. Never both. `picture_url` is the product picture the page named,
    for a caller that may keep it (`check_now`); the watch never does."""

    reading: PageSnapshot | None
    error: str | None
    picture_url: str | None = None


def _settle(item: WishlistItem, error: str | None, today: date) -> None:
    """A check's outcome on the item: its error kept or cleared, and its
    next check a cadence from `today` either way — the one spelling for a
    reading, a page that refused, and a check that failed on our side."""
    item.last_check_error = None if error is None else error[:ERROR_MAX]
    item.next_check_on = next_check_on(item.check_cadence, today)


async def record_failure(
    session: AsyncSession, item_id: uuid.UUID, *, today: date, error: str = CHECK_FAILED
) -> None:
    """A check that failed with something other than the page refusing
    (`check_price` keeps those itself): the failure is still written to the
    item and its next check still moves (`_settle`), so an item that breaks
    the check is not retried every run with nothing to show for it. In a
    transaction of its own — the caller has rolled the failed one back.
    Commits."""
    item = await session.get(WishlistItem, item_id, populate_existing=True)
    if item is None:
        return
    _settle(item, error, today)
    await session.flush()
    await session.commit()


async def picture_from_link(
    session: AsyncSession, settings: SettingsService, url: str | None
) -> tuple[bytes | None, str | None]:
    """The picture at `url` (a page's product photo, or one a person gave
    the address of), fetched under the link-reading rules — or no picture
    and why. Never a refusal of what asked for it: the item is what was
    wanted, and its picture a nicety."""
    if not url:
        return None, None
    reader = await web_reader.reader_of_saved(settings, url)
    if reader is None:
        return None, READING_OFF
    # Nothing is held while the picture downloads.
    await session.commit()
    try:
        return await reader.picture(url), None
    except web.Refused as e:
        return None, str(e)


def due_for_check(today: date) -> ColumnElement[bool]:
    """Items the watch reads on `today`: still wanted, not deleted, with a
    link and a cadence, and due today or earlier. An item with a cadence and
    no date is due — the date is the watch's own bookkeeping, which undoing
    a cadence change does not restore (`change_log`), and an item that
    should be watched must never silently not be."""
    return (
        (WishlistItem.status == "wanted")
        & ~WishlistItem.is_deleted
        & (WishlistItem.check_cadence != "off")
        & WishlistItem.url.is_not(None)
        & (WishlistItem.url != "")
        & or_(WishlistItem.next_check_on.is_(None), WishlistItem.next_check_on <= today)
    )


async def check_price(
    session: AsyncSession,
    settings: SettingsService,
    item: WishlistItem,
    *,
    today: date,
    user_id: uuid.UUID | None,
    reader_for: ReaderFor = web_reader.reader_of_saved,
    db: asyncio.Lock | None = None,
    before_read: Callable[[str], Awaitable[None]] | None = None,
) -> CheckResult:
    """Read `item`'s page now and keep what it said.

    On success the reading is kept by the item's link (the same history a
    chat's reading of that link joins) and the item's last error is cleared;
    on failure the reason is kept on the item (`last_check_error`). Either
    way, an item with a cadence is next due a cadence from `today`
    (`next_check_on`) — a page that fails every day is not read every hour.

    Raises `ReadingOff` while link reading is off, and InvariantViolation for
    an item with no link; neither touches the item.

    Commits twice: before the page is loaded, so nothing is held while it
    loads (which can take half a minute), and after the outcome is written,
    so a failure is kept even though the request that asked fails with it.
    `user_id` is who asked; None for the schedule.
    """
    url = item.url
    if not url:
        raise InvariantViolation(NO_LINK)
    guard: AbstractAsyncContextManager[Any] = db if db is not None else nullcontext()
    item_id, budget_id = item.id, item.budget_id
    async with guard:
        reader = await reader_for(settings, url)
        if reader is None:
            raise ReadingOff()
        await session.commit()

    if before_read is not None:
        await before_read(url)
    try:
        page, loaded = await reader.visit(url)
        error = None
    except web.Refused as e:
        page, loaded, error = None, None, (str(e).strip() or COULD_NOT_LOAD)

    async with guard:
        # Read again: the page took its time, and the item may have been
        # edited meanwhile — its cadence is what the next check counts by.
        fresh = await session.get(WishlistItem, item_id, populate_existing=True)
        reading = None
        if page is not None and loaded is not None:
            # By the link, whatever became of the item: it is what the page
            # said, and any wish with that link shares it.
            reading = await PageSnapshotService(session).record(
                budget_id, url, page, loaded, source="check", user_id=user_id
            )
        if fresh is not None:
            _settle(fresh, error, today)
        await session.flush()
        await session.commit()
    return CheckResult(
        reading=reading, error=error, picture_url=page.get("image") if page else None
    )
