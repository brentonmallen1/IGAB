"""Recording a point in an asset's value register, with its undo records.

One home for the sequence, because two paths write a point a person can
undo: typing a value (`api/v1/assets.add_value`) and pressing Check now on a
house (`api/v1/property_valuations`). Both must leave the same records —
the point, and the (`manual_value`, `value_as_of`) pair it drags along — or
⌘Z after one of them restores a different state than after the other.
"""

import uuid
from datetime import date
from decimal import Decimal

from igab.db.models import Asset, AssetValueSnapshot
from igab.repositories.asset_repo import AssetRepository
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match


async def record_derived_move(
    recorder: ChangeRecorder, budget_id: uuid.UUID, asset: Asset, before: dict
) -> None:
    """A value-point operation drags (`manual_value`, `value_as_of`) along;
    recording the pair's move as an explicit asset update in the same batch
    is what lets undo restore it by field instead of re-deriving."""
    after = snapshot("asset", asset)
    if snapshots_match(after, before):  # non-empty diff — the pair moved
        await recorder.record(
            budget_id=budget_id,
            entity_type="asset",
            entity_id=asset.id,
            action="update",
            before=before,
            after=after,
        )


async def record_value_point(
    repo: AssetRepository,
    recorder: ChangeRecorder,
    budget_id: uuid.UUID,
    asset: Asset,
    value_date: date,
    value: Decimal,
    source: str = "manual",
) -> AssetValueSnapshot:
    """Upsert the day's point and record it. One batch: the point and the
    derived pair undo as a unit. A second entry on the same date replaces
    the first, so the record is an update with the replaced figure as
    `before`."""
    with recorder.batch():
        existing = next((v for v in await repo.get_values(asset.id) if v.date == value_date), None)
        point_before = snapshot("asset_value", existing) if existing is not None else None
        asset_before = snapshot("asset", asset)
        point = await repo.upsert_value(asset, value_date, value, source=source)
        point_after = snapshot("asset_value", point)
        # Derived pair first, point last: ⌘Z's toast names a batch's newest
        # row, and "add a value point" is what the person did.
        await record_derived_move(recorder, budget_id, asset, asset_before)
        if point_before is None:
            await recorder.record(
                budget_id=budget_id,
                entity_type="asset_value",
                entity_id=point.id,
                action="create",
                after=point_after,
            )
        elif snapshots_match(point_after, point_before):
            await recorder.record(
                budget_id=budget_id,
                entity_type="asset_value",
                entity_id=point.id,
                action="update",
                before=point_before,
                after=point_after,
            )
    return point
