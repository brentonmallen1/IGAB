"""The daily read of assets whose value is checked online: houses through
RealtyAPI, cars through CarAPI. One loop for both, so the manners below are
kept once.

Every due item — tracking on, in a budget whose cadence is not off, due today
or never read — is checked through the same reading Check now takes. What
differs is one step: the estimate a run records into the value register is
**not** recorded in the change log. Nobody did it; a ⌘Z the next morning
should take back what the person last did, not the night's estimate. That is
this job's named exclusion from the universal-recording rule
(`services/change_log.py`).

Manners, because every request is billed: at most `PER_RUN` items a run (the
rest are still due tomorrow), one at a time, and an item whose budget's
last-seen balance cannot cover a check is refused before it asks
(`domain.credits`), with its next check moved on rather than retried hourly.
Each item commits on its own, so one item's failure costs only that item.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Protocol

import httpx
from sqlalchemy import Select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Asset
from igab.domain.dates import next_check_on
from igab.domain.exceptions import CheckRefused
from igab.domain.valuations import ESTIMATE_SOURCE
from igab.repositories.asset_repo import AssetRepository

logger = logging.getLogger(__name__)

#: Items read in one run at most, per kind. Longest-overdue first.
PER_RUN = 20

SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


class CheckedProfile(Protocol):
    """What the loop reads and writes on a house's or a car's profile."""

    asset_id: Any
    next_check_on: date | None
    last_error: str | None
    last_error_at: datetime | None


@dataclass(frozen=True)
class CheckJob:
    #: "property values" — for the log.
    name: str
    profile_model: Any
    #: The due profiles' ids, longest-overdue first, for `today`.
    due: Callable[[date], Select]
    #: Read one item and return the estimate to record today, or None.
    #: Raises `CheckRefused` before any request when it may not spend.
    check: Callable[
        [AsyncSession, Asset, Any, date, httpx.AsyncBaseTransport | None],
        Awaitable[Decimal | None],
    ]
    #: The item's budget's cadence, for moving a refused item on.
    cadence: Callable[[AsyncSession, Asset], Awaitable[str]]


@dataclass
class ValuationRun:
    checked: list[uuid.UUID] = field(default_factory=list)
    refused: list[uuid.UUID] = field(default_factory=list)
    failed: list[uuid.UUID] = field(default_factory=list)


async def run_checks(
    job: CheckJob,
    today: date,
    *,
    session_factory: SessionFactory,
    transport: httpx.AsyncBaseTransport | None = None,
) -> ValuationRun:
    run = ValuationRun()
    async with session_factory() as session:
        due = list((await session.execute(job.due(today).limit(PER_RUN))).scalars())
        for profile_id in due:
            try:
                profile = await session.get(job.profile_model, profile_id, populate_existing=True)
                if profile is None:
                    continue
                asset = await session.get(Asset, profile.asset_id)
                if asset is None:
                    continue
                try:
                    estimate = await job.check(session, asset, profile, today, transport)
                except CheckRefused as exc:
                    # Nothing was asked. Say why on the item, and move its
                    # next check on — a refused item is not retried hourly.
                    profile.last_error = str(exc)
                    profile.last_error_at = datetime.now(UTC)
                    profile.next_check_on = next_check_on(await job.cadence(session, asset), today)
                    await session.commit()
                    run.refused.append(profile_id)
                    continue
                if estimate is not None:
                    await AssetRepository(session).upsert_value(
                        asset, today, estimate, source=ESTIMATE_SOURCE
                    )
                await session.commit()
                run.checked.append(profile_id)
            except Exception:
                logger.exception("%s: checking %s failed", job.name, profile_id)
                await session.rollback()
                run.failed.append(profile_id)
                try:
                    stuck = await session.get(job.profile_model, profile_id)
                    if stuck is not None:
                        stuck.last_error = "The check failed on the server. It will try again."
                        stuck.last_error_at = datetime.now(UTC)
                        stuck.next_check_on = next_check_on("daily", today)
                        await session.commit()
                except Exception:
                    await session.rollback()
                    logger.exception("%s: recording %s failed", job.name, profile_id)
    if run.checked or run.refused or run.failed:
        logger.info(
            "%s: %d checked, %d refused, %d failed",
            job.name,
            len(run.checked),
            len(run.refused),
            len(run.failed),
        )
    return run
