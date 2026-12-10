"""The daily read of houses whose value is tracked online — the house's
`CheckJob` for the shared loop (`tasks/value_checks.py`), which keeps the
manners and the change-log exclusion for both houses and cars."""

from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Asset, PropertyProfile, PropertyValuationSettings
from igab.repositories.property_filters import IS_TRACKED_HOUSE
from igab.services import property_valuations as pv
from igab.tasks.value_checks import CheckJob, SessionFactory, ValuationRun, run_checks

__all__ = ["ValuationRun", "run_property_valuations", "run_scheduled_property_valuations"]


def _due(today: date):
    return (
        select(PropertyProfile.id)
        .join(Asset, Asset.id == PropertyProfile.asset_id)
        .join(PropertyValuationSettings, PropertyValuationSettings.budget_id == Asset.budget_id)
        .where(
            IS_TRACKED_HOUSE,
            PropertyValuationSettings.cadence != "off",
            or_(PropertyProfile.next_check_on.is_(None), PropertyProfile.next_check_on <= today),
        )
        .order_by(PropertyProfile.next_check_on.asc().nulls_first(), PropertyProfile.id)
    )


async def _check(
    session: AsyncSession,
    asset: Asset,
    profile: PropertyProfile,
    today: date,
    transport: httpx.AsyncBaseTransport | None,
) -> Decimal | None:
    row = await pv.get_settings(session, asset.budget_id)
    result = await pv.check_property(
        session, asset, profile, row, today=today, now=datetime.now(UTC), transport=transport
    )
    estimate, _ = await pv.estimate_to_record(session, asset, today, result)
    return estimate


async def _cadence(session: AsyncSession, asset: Asset) -> str:
    return pv.cadence_of(await pv.get_settings(session, asset.budget_id))


HOUSES = CheckJob(
    name="property values",
    profile_model=PropertyProfile,
    due=_due,
    check=_check,
    cadence=_cadence,
)


async def run_property_valuations(
    today: date,
    *,
    session_factory: SessionFactory,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ValuationRun:
    return await run_checks(HOUSES, today, session_factory=session_factory, transport=transport)


async def run_scheduled_property_valuations() -> ValuationRun:
    """The scheduler's entry: today in the server's own day, real sessions."""
    from igab.db.session import AsyncSessionLocal
    from igab.utils.clock import today_server_local

    return await run_property_valuations(today_server_local(), session_factory=AsyncSessionLocal)
