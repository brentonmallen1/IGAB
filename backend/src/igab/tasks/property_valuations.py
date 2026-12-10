"""The daily read of houses whose value is tracked online.

Every house with an address and tracking on, in a budget whose cadence is not
off, that is due today or has never been read, is checked through
`services.property_valuations.check_property` — the same reading Check now
takes. What differs is one step: the estimate this run records into the value
register is **not** recorded in the change log. Nobody did it; a ⌘Z the next
morning should take back what the person last did, not the night's estimate.
That is this job's named exclusion from the universal-recording rule
(`services/change_log.py`).

Manners, because every request is billed: at most `PER_RUN` houses a run
(the rest are still due tomorrow), one house at a time, and a budget whose
last-seen balance cannot cover a check is skipped before it asks
(`credits_refusal`). Each house commits on its own, so one house's failure
costs only that house.
"""

import logging
import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Asset, PropertyProfile, PropertyValuationSettings
from igab.domain.dates import next_check_on
from igab.repositories.asset_repo import AssetRepository
from igab.services import property_valuations as pv

logger = logging.getLogger(__name__)

#: Houses read in one run at most. Longest-overdue first.
PER_RUN = 20

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


@dataclass
class ValuationRun:
    checked: list[uuid.UUID] = field(default_factory=list)
    refused: list[uuid.UUID] = field(default_factory=list)
    failed: list[uuid.UUID] = field(default_factory=list)


def _due(today: date):
    return (
        select(PropertyProfile.id)
        .join(Asset, Asset.id == PropertyProfile.asset_id)
        .join(PropertyValuationSettings, PropertyValuationSettings.budget_id == Asset.budget_id)
        .where(
            Asset.is_deleted == False,  # noqa: E712
            Asset.asset_type == "property",
            PropertyProfile.enabled == True,  # noqa: E712
            PropertyValuationSettings.cadence != "off",
            or_(PropertyProfile.next_check_on.is_(None), PropertyProfile.next_check_on <= today),
        )
    )


async def run_property_valuations(
    today: date,
    *,
    session_factory: SessionFactory,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ValuationRun:
    run = ValuationRun()
    async with session_factory() as session:
        due = list(
            (
                await session.execute(
                    _due(today)
                    .order_by(PropertyProfile.next_check_on.asc().nulls_first(), PropertyProfile.id)
                    .limit(PER_RUN)
                )
            ).scalars()
        )
        for profile_id in due:
            try:
                profile = await session.get(PropertyProfile, profile_id, populate_existing=True)
                if profile is None:
                    continue
                asset = await session.get(Asset, profile.asset_id)
                if asset is None:
                    continue
                row = await pv.get_settings(session, asset.budget_id)
                try:
                    await pv.check_property(
                        session,
                        asset,
                        profile,
                        row,
                        today=today,
                        now=datetime.now(UTC),
                        transport=transport,
                    )
                except pv.CheckRefused as exc:
                    # Nothing was asked. Say why on the house, and move its
                    # next check on — a refused house is not retried hourly.
                    profile.last_error = str(exc)
                    profile.last_error_at = datetime.now(UTC)
                    profile.next_check_on = next_check_on(pv.cadence_of(row), today)
                    await session.commit()
                    run.refused.append(profile_id)
                    continue
                estimate, _ = await pv.estimate_to_record(session, asset, today)
                if estimate is not None:
                    await AssetRepository(session).upsert_value(
                        asset, today, estimate, source=pv.ESTIMATE_SOURCE
                    )
                await session.commit()
                run.checked.append(profile_id)
            except Exception:
                logger.exception("property values: checking house %s failed", profile_id)
                await session.rollback()
                run.failed.append(profile_id)
                try:
                    stuck = await session.get(PropertyProfile, profile_id)
                    if stuck is not None:
                        stuck.last_error = "The check failed on the server. It will try again."
                        stuck.last_error_at = datetime.now(UTC)
                        stuck.next_check_on = next_check_on("daily", today)
                        await session.commit()
                except Exception:
                    await session.rollback()
                    logger.exception("property values: recording house %s failed", profile_id)
    if run.checked or run.refused or run.failed:
        logger.info(
            "property values: %d checked, %d refused, %d failed",
            len(run.checked),
            len(run.refused),
            len(run.failed),
        )
    return run


async def run_scheduled_property_valuations() -> ValuationRun:
    """The scheduler's entry: today in the server's own day, real sessions."""
    from igab.db.session import AsyncSessionLocal
    from igab.utils.clock import today_server_local

    return await run_property_valuations(today_server_local(), session_factory=AsyncSessionLocal)
