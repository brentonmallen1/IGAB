"""Recording what a page said each time it was read, and finding a wish's
readings again.

The readings are rows (`PageSnapshot`); a screenshot, when the browser took
one, is a file under ATTACHMENTS_DIR/page_snapshots — a folder the nightly
attachment sweep knows about (`tasks/attachment_sweep.py`). Each link keeps
its latest `web.SNAPSHOTS_KEPT` readings. An older one's row goes at once and
its picture with the nightly sweep, once no row names it — never before the
row is gone for good, so a rollback cannot leave a reading without its
picture.

A price someone entered by hand is a reading of the wish, not of a link
(`price_seen.HAND`): it is never pruned, and only it can be removed.
`for_wishes` is the one place a wish's history is gathered, both kinds
merged. The rules for one live in `domain/price_seen.py`.
"""

import asyncio
import logging
import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import web
from igab.config import settings
from igab.db.models import PageSnapshot
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.domain.price_seen import HAND, Reading, check_hand_price, hand_sort_at, price_trail
from igab.services.page_loaders import Loaded

log = logging.getLogger(__name__)

#: Under ATTACHMENTS_DIR. Named in the attachment sweep, which otherwise
#: removes every file no receipt points at.
SNAPSHOT_DIR = "page_snapshots"
SOURCES = ("chat", "check")


def _extension(picture: bytes) -> str:
    return "png" if picture.startswith(b"\x89PNG") else "jpg"


def media_type(path: str) -> str:
    return "image/png" if path.endswith(".png") else "image/jpeg"


def _price(page: dict[str, Any]) -> Decimal | None:
    try:
        return Decimal(str(page["price"])) if page.get("price") is not None else None
    except InvalidOperation:
        return None


def reading(snapshot: PageSnapshot) -> Reading:
    return Reading(
        snapshot.id,
        snapshot.price,
        snapshot.currency,
        snapshot.seen_at,
        snapshot.screenshot_path is not None,
        snapshot.source,
        snapshot.seen_on,
        snapshot.note,
        snapshot.user_id,
    )


def trail_of(readings: list[PageSnapshot]) -> dict[str, Any] | None:
    """A wish's price trail from its readings gathered by `for_wishes`."""
    return price_trail([reading(s) for s in readings])


class PageSnapshotService:
    def __init__(self, session: AsyncSession, base_dir: Path | None = None) -> None:
        self.session = session
        self.base_dir = base_dir or Path(settings.ATTACHMENTS_DIR)

    async def record(
        self,
        budget_id: uuid.UUID,
        url: str,
        page: dict[str, Any],
        loaded: Loaded,
        *,
        source: str,
        user_id: uuid.UUID | None = None,
    ) -> PageSnapshot:
        key = web.link_key(url) or url
        snapshot = PageSnapshot(
            id=uuid.uuid4(),
            budget_id=budget_id,
            url=url,
            link_key=key,
            final_url=loaded.url,
            title=page.get("title"),
            price=_price(page),
            currency=web.currency_code(page.get("currency")) if _price(page) is not None else None,
            via=loaded.via,
            source=source,
            user_id=user_id,
            # The moment it was read, not the transaction's start: two
            # readings in one transaction must still come out in order.
            seen_at=datetime.now(UTC),
        )
        if loaded.screenshot:
            snapshot.screenshot_path = (
                f"{SNAPSHOT_DIR}/{budget_id}/{snapshot.id}.{_extension(loaded.screenshot)}"
            )
        self.session.add(snapshot)
        await self.session.flush()
        if loaded.screenshot and snapshot.screenshot_path:
            await asyncio.to_thread(self._write, snapshot.screenshot_path, loaded.screenshot)
        await self._prune(budget_id, key)
        return snapshot

    async def keep_from_chat(
        self, budget_id: uuid.UUID, url: str, page: dict[str, Any], loaded: Loaded
    ) -> PageSnapshot | None:
        """A reading taken in a chat, kept and committed at once: nothing else
        commits a chat turn's session, which is why memories and actions
        commit their own (`MemoryService.remember`). A reading that cannot be
        kept costs the record, never the answer — and is held in a savepoint,
        so the turn's later lookups do not fail behind it."""
        try:
            async with self.session.begin_nested():
                snapshot = await self.record(budget_id, url, page, loaded, source="chat")
        except Exception:  # noqa: BLE001
            log.warning("Could not keep a reading of a pasted link", exc_info=True)
            return None
        await self.session.commit()
        return snapshot

    def _write(self, relative: str, picture: bytes) -> None:
        path = self.base_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(picture)

    async def _prune(self, budget_id: uuid.UUID, key: str) -> None:
        rows = await self.session.execute(
            select(PageSnapshot.id)
            # A hand-entered price has no link, so it is never among these.
            .where(PageSnapshot.budget_id == budget_id, PageSnapshot.link_key == key)
            .order_by(PageSnapshot.seen_at.desc(), PageSnapshot.id.desc())
            .offset(web.SNAPSHOTS_KEPT)
        )
        old = list(rows.scalars())
        if old:
            await self.session.execute(delete(PageSnapshot).where(PageSnapshot.id.in_(old)))

    async def for_wishes(
        self, budget_id: uuid.UUID, wishes: Sequence[tuple[uuid.UUID, str | None]]
    ) -> dict[uuid.UUID, list[PageSnapshot]]:
        """Each wish's readings, newest first, keyed by wish id: what its
        link's page said whenever anyone read it, and the prices entered by
        hand on that wish. Two wishes with the same link share the page's
        readings; a hand-entered price stays with its own wish."""
        key_of = {wid: web.link_key(url) if url else None for wid, url in wishes}
        keys = {k for k in key_of.values() if k}
        ids = list(key_of)
        if not ids:
            return {}
        rows = await self.session.execute(
            select(PageSnapshot)
            .where(
                PageSnapshot.budget_id == budget_id,
                or_(PageSnapshot.link_key.in_(keys), PageSnapshot.wish_id.in_(ids)),
            )
            .order_by(PageSnapshot.seen_at.desc(), PageSnapshot.id.desc())
        )
        by_key: dict[str, list[PageSnapshot]] = {}
        by_wish: dict[uuid.UUID, list[PageSnapshot]] = {}
        for snapshot in rows.scalars():
            if snapshot.wish_id is not None:
                by_wish.setdefault(snapshot.wish_id, []).append(snapshot)
            elif snapshot.link_key is not None:
                by_key.setdefault(snapshot.link_key, []).append(snapshot)
        found: dict[uuid.UUID, list[PageSnapshot]] = {}
        for wid, key in key_of.items():
            merged = by_wish.get(wid, []) + (by_key.get(key, []) if key else [])
            merged.sort(key=lambda s: (s.seen_at, s.id), reverse=True)
            found[wid] = merged
        return found

    async def add_by_hand(
        self,
        budget_id: uuid.UUID,
        wish_id: uuid.UUID,
        *,
        price: Decimal,
        currency: str,
        day: date,
        today: date,
        utc_offset_minutes: int,
        note: str | None,
        user_id: uuid.UUID,
    ) -> PageSnapshot:
        """A price someone saw, on the day they saw it (`check_hand_price`),
        sorted among the page's readings by that day (`hand_sort_at`)."""
        note = check_hand_price(price, day, today, note)
        snapshot = PageSnapshot(
            id=uuid.uuid4(),
            budget_id=budget_id,
            wish_id=wish_id,
            price=price,
            currency=currency,
            source=HAND,
            note=note,
            user_id=user_id,
            seen_on=day,
            seen_at=hand_sort_at(day, today, datetime.now(UTC), utc_offset_minutes),
        )
        self.session.add(snapshot)
        await self.session.flush()
        return snapshot

    async def remove_by_hand(
        self,
        budget_id: uuid.UUID,
        wish_id: uuid.UUID,
        wish_url: str | None,
        snapshot_id: uuid.UUID,
    ) -> PageSnapshot:
        """Remove a price entered by hand on this wish, and return it (its
        fields stay readable) for the change log. Anything that is not this
        wish's — another wish's price, another link's reading — is not found.
        This wish's page readings are the record of what its page said, and
        are not removed here."""
        snapshot = await self.get(budget_id, snapshot_id)
        key = web.link_key(wish_url) if wish_url else None
        mine = (
            snapshot.wish_id == wish_id
            if snapshot.source == HAND
            else (key is not None and snapshot.link_key == key)
        )
        if not mine:
            raise NotFoundError("Price", str(snapshot_id))
        if snapshot.source != HAND:
            raise InvariantViolation("Only a price entered by hand can be removed.")
        await self.session.delete(snapshot)
        await self.session.flush()
        return snapshot

    async def get(self, budget_id: uuid.UUID, snapshot_id: uuid.UUID) -> PageSnapshot:
        snapshot = await self.session.get(PageSnapshot, snapshot_id)
        if snapshot is None or snapshot.budget_id != budget_id:
            raise NotFoundError("Page snapshot", str(snapshot_id))
        return snapshot

    def screenshot_file(self, snapshot: PageSnapshot) -> Path | None:
        if not snapshot.screenshot_path:
            return None
        path = self.base_dir / snapshot.screenshot_path
        return path if path.is_file() else None
