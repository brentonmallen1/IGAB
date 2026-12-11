"""Assets and their dated value points.

The one writer of the (`manual_value`, `value_as_of`) pair: every mutation of
the snapshot series re-derives both from the newest surviving point, so the
pair can never drift apart or outlive the row it came from. Writing either
column anywhere else is how the freshest point on the net-worth chart becomes
the one with no provenance (`Liability.manual_balance`'s standing defect).
"""

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import Select, select, update
from sqlalchemy.orm import with_expression

from igab.db.models import Asset, AssetValueSnapshot, Liability
from igab.repositories.base import BaseRepository
from igab.repositories.property_filters import IS_VALUED_ONLINE


class AssetRepository(BaseRepository[Asset]):
    model = Asset

    @staticmethod
    def with_valued_online[T: tuple[Any, ...]](stmt: Select[T]) -> Select[T]:
        """Load `Asset.valued_online`. The only way to populate it: `AssetOut`
        requires the field, so a path that skips this raises instead of
        calling a tracked house "Manually valued".

        Callers add `populate_existing=True`. It is load-bearing: the field
        is a fact about the profile tables, and SQLAlchemy leaves a
        with_expression attribute alone on a row the session already holds.
        """
        return stmt.options(with_expression(Asset.valued_online, IS_VALUED_ONLINE))

    async def get_all(self, budget_id: uuid.UUID) -> list[Asset]:
        result = await self.session.execute(
            self.with_valued_online(select(Asset))
            .where(Asset.budget_id == budget_id, Asset.is_deleted == False)  # noqa: E712
            .order_by(Asset.name)
            .execution_options(populate_existing=True)
        )
        return list(result.scalars().all())

    async def get(self, id: uuid.UUID) -> Asset | None:
        """A live asset with `valued_online` loaded. Autoflush is off here:
        flush pending edits first, or `populate_existing` reads them away."""
        result = await self.session.execute(
            self.with_valued_online(select(Asset))
            .where(Asset.id == id, Asset.is_deleted == False)  # noqa: E712
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def create(self, **kwargs: Any) -> Asset:
        # The base create's `session.refresh` leaves the served field unset.
        return await self.get_or_raise((await super().create(**kwargs)).id)

    async def get_values(self, asset_id: uuid.UUID) -> list[AssetValueSnapshot]:
        """Newest first — the order the value register reads in."""
        result = await self.session.execute(
            select(AssetValueSnapshot)
            .where(AssetValueSnapshot.asset_id == asset_id)
            .order_by(AssetValueSnapshot.date.desc())
        )
        return list(result.scalars().all())

    async def upsert_value(
        self,
        asset: Asset,
        value_date: date,
        value: Decimal,
        source: str = "manual",
    ) -> AssetValueSnapshot:
        """One point per day: a second entry for the same date replaces it.
        Mirrors LiabilityRepository.upsert_snapshot, then re-derives the
        denormalised pair."""
        result = await self.session.execute(
            select(AssetValueSnapshot).where(
                AssetValueSnapshot.asset_id == asset.id,
                AssetValueSnapshot.date == value_date,
            )
        )
        existing = result.scalar_one_or_none()
        if existing is not None:
            existing.value = value
            existing.source = source
            snapshot = existing
        else:
            snapshot = AssetValueSnapshot(
                asset_id=asset.id, date=value_date, value=value, source=source
            )
            self.session.add(snapshot)
        await self.session.flush()
        await self._rederive(asset)
        return snapshot

    async def update_value(
        self, asset: Asset, snapshot_id: uuid.UUID, value: Decimal
    ) -> AssetValueSnapshot | None:
        """Correct one point's figure. The date is identity here (one point
        per day); moving a point is a delete plus a new entry. A corrected
        point is typed, whatever wrote it first: a fixed online estimate
        left as "estimate" was overwritten by the next check that day."""
        snapshot = await self.session.get(AssetValueSnapshot, snapshot_id)
        if snapshot is None or snapshot.asset_id != asset.id:
            return None
        snapshot.value = value
        snapshot.source = "manual"
        await self.session.flush()
        await self._rederive(asset)
        return snapshot

    async def delete_value(self, asset: Asset, snapshot_id: uuid.UUID) -> bool:
        snapshot = await self.session.get(AssetValueSnapshot, snapshot_id)
        if snapshot is None or snapshot.asset_id != asset.id:
            return False
        await self.session.delete(snapshot)
        await self.session.flush()
        await self._rederive(asset)
        return True

    async def _rederive(self, asset: Asset) -> None:
        """(`manual_value`, `value_as_of`) = the newest surviving point, as a
        pair — deleting the newest point must fall back to the one before it,
        never strand the columns pointing at a row that no longer exists."""
        result = await self.session.execute(
            select(AssetValueSnapshot)
            .where(AssetValueSnapshot.asset_id == asset.id)
            .order_by(AssetValueSnapshot.date.desc())
            .limit(1)
        )
        newest = result.scalars().first()
        asset.manual_value = newest.value if newest else None
        asset.value_as_of = newest.date if newest else None
        await self.session.flush()

    async def retire(self, asset: Asset) -> None:
        """Soft-delete, and unlink every liability pointing here ourselves:
        the FK's ondelete=SET NULL only fires on a real DELETE, which a soft
        delete never issues — the same duty AccountRepository.soft_delete
        carries for Category.linked_account_id. Named apart from the base
        class's id-keyed soft_delete because the unlink is not optional."""
        asset.is_deleted = True
        await self.session.execute(
            update(Liability)
            .where(Liability.linked_asset_id == asset.id)
            .values(linked_asset_id=None)
        )
        await self.session.flush()
