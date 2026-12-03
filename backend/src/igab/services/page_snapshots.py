"""Recording what a page said each time it was read, and finding a wish's
readings again.

The readings are rows (`PageSnapshot`); a screenshot, when the browser took
one, is a file under ATTACHMENTS_DIR/page_snapshots — a folder the nightly
attachment sweep knows about (`tasks/attachment_sweep.py`). Each link keeps
its latest `web.SNAPSHOTS_KEPT` readings. An older one's row goes at once and
its picture with the nightly sweep, once no row names it — never before the
row is gone for good, so a rollback cannot leave a reading without its
picture.
"""

import asyncio
import logging
import uuid
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import web
from igab.config import settings
from igab.db.models import PageSnapshot
from igab.domain.exceptions import NotFoundError
from igab.domain.price_seen import Reading, price_trail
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
    )


def trail_of(seen: dict[str, list[PageSnapshot]], url: str | None) -> dict[str, Any] | None:
    """A link's price trail from readings gathered by `by_link`."""
    key = web.link_key(url) if url else None
    return price_trail([reading(s) for s in seen.get(key, [])]) if key else None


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
        snapshot = PageSnapshot(
            id=uuid.uuid4(),
            budget_id=budget_id,
            url=url,
            link_key=web.link_key(url) or url,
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
        await self._prune(budget_id, snapshot.link_key)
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
            .where(PageSnapshot.budget_id == budget_id, PageSnapshot.link_key == key)
            .order_by(PageSnapshot.seen_at.desc(), PageSnapshot.id.desc())
            .offset(web.SNAPSHOTS_KEPT)
        )
        old = list(rows.scalars())
        if old:
            await self.session.execute(delete(PageSnapshot).where(PageSnapshot.id.in_(old)))

    async def by_link(
        self, budget_id: uuid.UUID, urls: list[str | None]
    ) -> dict[str, list[PageSnapshot]]:
        """Each link's readings, newest first, keyed by `web.link_key`."""
        keys = {key for url in urls if url and (key := web.link_key(url))}
        if not keys:
            return {}
        rows = await self.session.execute(
            select(PageSnapshot)
            .where(PageSnapshot.budget_id == budget_id, PageSnapshot.link_key.in_(keys))
            .order_by(PageSnapshot.seen_at.desc(), PageSnapshot.id.desc())
        )
        found: dict[str, list[PageSnapshot]] = {}
        for snapshot in rows.scalars():
            found.setdefault(snapshot.link_key, []).append(snapshot)
        return found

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
