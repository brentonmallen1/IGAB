"""The daily read of cars whose value is tracked online — the car's
`CheckJob` for the shared loop (`tasks/value_checks.py`)."""

from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Asset, VehicleProfile, VehicleValuationSettings
from igab.repositories.property_filters import IS_TRACKED_CAR
from igab.services import vehicle_valuations as vv
from igab.tasks.value_checks import CheckJob, SessionFactory, ValuationRun, run_checks


def _due(today: date):
    return (
        select(VehicleProfile.id)
        .join(Asset, Asset.id == VehicleProfile.asset_id)
        .join(VehicleValuationSettings, VehicleValuationSettings.budget_id == Asset.budget_id)
        .where(
            IS_TRACKED_CAR,
            VehicleValuationSettings.cadence != "off",
            or_(VehicleProfile.next_check_on.is_(None), VehicleProfile.next_check_on <= today),
        )
        .order_by(VehicleProfile.next_check_on.asc().nulls_first(), VehicleProfile.id)
    )


async def _check(
    session: AsyncSession,
    asset: Asset,
    profile: VehicleProfile,
    today: date,
    transport: httpx.AsyncBaseTransport | None,
) -> Decimal | None:
    row = await vv.get_settings(session, asset.budget_id)
    result = await vv.check_vehicle(
        session, asset, profile, row, today=today, now=datetime.now(UTC), transport=transport
    )
    estimate, _ = await vv.estimate_to_record(session, asset, today, result)
    return estimate


async def _cadence(session: AsyncSession, asset: Asset) -> str:
    return vv.cadence_of(await vv.get_settings(session, asset.budget_id))


CARS = CheckJob(
    name="vehicle values",
    profile_model=VehicleProfile,
    due=_due,
    check=_check,
    cadence=_cadence,
)


async def run_vehicle_valuations(
    today: date,
    *,
    session_factory: SessionFactory,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ValuationRun:
    return await run_checks(CARS, today, session_factory=session_factory, transport=transport)


async def run_scheduled_vehicle_valuations() -> ValuationRun:
    """The scheduler's entry: today in the server's own day, real sessions."""
    from igab.db.session import AsyncSessionLocal
    from igab.utils.clock import today_server_local

    return await run_vehicle_valuations(today_server_local(), session_factory=AsyncSessionLocal)
