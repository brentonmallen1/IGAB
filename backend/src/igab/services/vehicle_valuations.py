"""Reading a car's estimated value from CarAPI, and serving what was read.

A check asks CarAPI two things about the car's make, model and year
(`integrations/carapi/client.py`): its valuation, adjusted for the odometer,
and the current value its cost-of-ownership model fits on live listings.
Each is kept as its own series (`AssetValuation`, estimators
`carapi_valuation` and `carapi_ownership`), and the two are a **range**, not
a blend (`domain.valuations.daily_range`):

- the higher is the car's **best case**, and is what is recorded into the
  value register and so counted in net worth — the household chose to count
  the best case and show the range beside it (2026-12-10);
- the lower is the bottom of the range, drawn as a band under the line.

Both price the base model: CarAPI has no trim, so the range is two models'
disagreement about one car, not a dealer's spread. A car named by its VIN is
decoded once when described (`decode_vin`, one credit); its fuel then
refines both figures, and nothing else of the decode is sent.

Rules, each pinned by a test:

- **One figure failing does not sink the other**, except for credits: a spent
  allowance answers every call the same way, and each would be billed.
- **The estimate never overwrites a figure typed by hand on the same day**
  (`asset_values.typed_on`), as for a house.
- **Credits are never spent past the allowance** (`domain.credits`), believed
  until the renewal CarAPI announces.
- **The next check moves whatever happened.**

Who records what is as for a house: Check now records the register point it
writes, so ⌘Z takes it back; the scheduled run does not
(`tasks/value_checks.py`).
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.config import settings as app_config
from igab.db.models import (
    Asset,
    AssetValuation,
    VehicleProfile,
    VehicleValuationSettings,
)
from igab.domain.credits import credits_refusal as domain_credits_refusal
from igab.domain.dates import CheckCadence, check_cadence, first_check_on, next_check_on
from igab.domain.exceptions import CheckRefused
from igab.domain.valuations import RangePoint, ValuePoint, daily_range
from igab.integrations.carapi.client import (
    CHECK_COST,
    DECODE_COST,
    VOICE,
    Car,
    CarAPIClient,
    CarAPIError,
    Decoded,
)
from igab.repositories.property_filters import IS_TRACKED_CAR
from igab.services import provider_keys
from igab.services.asset_values import HAND_POINT_KEPT, store_readings, typed_on
from igab.services.provider_keys import KeySource

DEFAULT_CADENCE = "monthly"
VALUATION = "carapi_valuation"
OWNERSHIP = "carapi_ownership"
ESTIMATORS = (VALUATION, OWNERSHIP)
ESTIMATOR_LABELS = {VALUATION: "CarAPI valuation", OWNERSHIP: "CarAPI market value"}

NO_KEY = "No CarAPI key. Add one in Settings → Car values, or set CAR_API_KEY on the server."

# ── settings ─────────────────────────────────────────────────────────────────


async def get_settings(session: AsyncSession, budget_id: uuid.UUID) -> VehicleValuationSettings:
    """The budget's row, or an unsaved one holding the defaults."""
    row = await session.scalar(
        select(VehicleValuationSettings).where(VehicleValuationSettings.budget_id == budget_id)
    )
    if row is not None:
        return row
    return VehicleValuationSettings(budget_id=budget_id, cadence=DEFAULT_CADENCE)


async def ensure_settings(session: AsyncSession, budget_id: uuid.UUID) -> VehicleValuationSettings:
    """The budget's row, made with the defaults if it has none — unrecorded,
    as the house's is: it holds the defaults already served."""
    row = await get_settings(session, budget_id)
    if row not in session:
        session.add(row)
        await session.flush()
    return row


def key_source(row: VehicleValuationSettings) -> KeySource:
    return provider_keys.key_source(row.api_key_encrypted, app_config.CAR_API_KEY)


def api_key(row: VehicleValuationSettings) -> str | None:
    return provider_keys.api_key(row.api_key_encrypted, app_config.CAR_API_KEY)


def cadence_of(row: VehicleValuationSettings) -> CheckCadence:
    return check_cadence(row.cadence)


async def tracked_cars(session: AsyncSession, budget_id: uuid.UUID) -> int:
    """Cars a scheduled check would read — the cost estimate's multiplier."""
    return int(
        await session.scalar(
            select(func.count())
            .select_from(VehicleProfile)
            .join(Asset, Asset.id == VehicleProfile.asset_id)
            .where(Asset.budget_id == budget_id, IS_TRACKED_CAR)
        )
        or 0
    )


async def bring_checks_forward(session: AsyncSession, budget_id: uuid.UUID, today: date) -> None:
    """A changed cadence starts again from tomorrow (`first_check_on`)."""
    due = first_check_on(cadence_of(await get_settings(session, budget_id)), today)
    for profile in await session.scalars(
        select(VehicleProfile)
        .join(Asset, Asset.id == VehicleProfile.asset_id)
        .where(Asset.budget_id == budget_id, IS_TRACKED_CAR)
    ):
        profile.next_check_on = due


def credits_refusal(
    row: VehicleValuationSettings, now: datetime, cost: int = CHECK_COST
) -> str | None:
    return domain_credits_refusal(
        service=VOICE.service,
        cost=cost,
        remaining=row.credits_remaining,
        seen_at=row.credits_seen_at,
        now=now,
        renews_at=row.credits_renew_at,
    )


# ── the check ────────────────────────────────────────────────────────────────


@dataclass
class VehicleCheck:
    #: Each figure that landed, by estimator.
    landed: dict[str, Decimal] = field(default_factory=dict)
    #: The failure, when a figure did not land.
    failed: str | None = None


def car_of(profile: VehicleProfile) -> Car:
    return Car(
        make=profile.make,
        model=profile.model,
        year=profile.year,
        miles=profile.odometer_miles,
        fuel=profile.fuel,
    )


def _remember_allowance(row: VehicleValuationSettings, client: CarAPIClient, now: datetime) -> None:
    """The newest allowance CarAPI announced, kept for the next pre-check."""
    if client.allowance is not None:
        row.credits_remaining = client.allowance.remaining
        row.credits_renew_at = client.allowance.renews_at
        row.credits_seen_at = now


def _usable_key(row: VehicleValuationSettings, now: datetime, cost: int) -> str:
    """The key to ask with, or `CheckRefused` before any request: no key, or
    fewer credits than the call needs."""
    key = api_key(row)
    if key is None:
        raise CheckRefused(NO_KEY)
    if (refusal := credits_refusal(row, now, cost)) is not None:
        raise CheckRefused(refusal)
    return key


async def decode_vin(
    row: VehicleValuationSettings,
    vin: str,
    *,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Decoded:
    """The car a VIN names, for describing it once. Raises `CheckRefused`
    before any request, and `CarAPIError` when CarAPI cannot decode it.
    `vin` is already normalized (`domain.vin.read_vin`)."""
    now = now or datetime.now(UTC)
    key = _usable_key(row, now, DECODE_COST)
    async with CarAPIClient(key, transport=transport) as client:
        try:
            return await client.decode(vin)
        finally:
            _remember_allowance(row, client, now)


async def check_vehicle(
    session: AsyncSession,
    asset: Asset,
    profile: VehicleProfile,
    row: VehicleValuationSettings,
    *,
    today: date,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> VehicleCheck:
    """Ask CarAPI for both figures and keep what landed. Raises
    `CheckRefused` before any request with no key or too few credits; a
    figure's own failure is kept, not raised. Does not write the register —
    `estimate_to_record` and its caller do."""
    now = now or datetime.now(UTC)
    key = _usable_key(row, now, CHECK_COST)

    result = VehicleCheck()
    car = car_of(profile)
    kinds: set[str] = set()
    async with CarAPIClient(key, transport=transport) as client:
        for estimator, ask in ((VALUATION, client.valuation), (OWNERSHIP, client.ownership)):
            try:
                result.landed[estimator] = await ask(car)
            except CarAPIError as exc:
                result.failed = str(exc)
                kinds.add(exc.kind)
                if exc.kind == "credits":
                    break
        _remember_allowance(row, client, now)
    if not result.landed and kinds == {"not_found"}:
        # Neither figure knows the car, and each 404 is billed: asking again
        # tomorrow would spend the same credits on the same answer.
        result.failed = not_listed(car)
        profile.enabled = False

    await store_readings(
        session, asset.id, [("value", e, ValuePoint(today, v)) for e, v in result.landed.items()]
    )
    profile.last_checked_at = now
    profile.next_check_on = next_check_on(cadence_of(row), today)
    if result.landed:
        profile.last_error = None
        profile.last_error_at = None
    else:
        profile.last_error = result.failed or "Nothing could be read."
        profile.last_error_at = now
    await session.flush()
    return result


def not_listed(car: Car) -> str:
    return (
        f"CarAPI does not list a {car.year} {car.make} {car.model}, so its checks are off. "
        "Use the names on its supported list (linked in Settings → Car values), "
        "then save the car to turn them back on."
    )


async def estimate_to_record(
    session: AsyncSession, asset: Asset, today: date, result: VehicleCheck
) -> tuple[Decimal | None, str | None]:
    """Today's best case — the higher figure that landed — to record in the
    register, or why not: nothing landed, or a person typed today's value."""
    if not result.landed:
        return None, None
    if await typed_on(session, asset.id, today):
        return None, HAND_POINT_KEPT
    return max(result.landed.values()), None


# ── what is served ───────────────────────────────────────────────────────────


@dataclass
class VehicleView:
    profile: VehicleProfile | None
    series: dict[str, list[ValuePoint]]
    #: Low and high on each day read; high is the best case recorded.
    range: list[RangePoint]


async def vehicle_view(session: AsyncSession, asset: Asset) -> VehicleView:
    profile = await session.scalar(
        select(VehicleProfile).where(VehicleProfile.asset_id == asset.id)
    )
    series: dict[str, list[ValuePoint]] = {}
    for estimator, day, value in await session.execute(
        select(AssetValuation.estimator, AssetValuation.date, AssetValuation.value)
        .where(
            AssetValuation.asset_id == asset.id,
            AssetValuation.kind == "value",
            AssetValuation.estimator.in_(ESTIMATORS),
        )
        .order_by(AssetValuation.estimator, AssetValuation.date)
    ):
        series.setdefault(estimator, []).append(ValuePoint(day, value))
    return VehicleView(profile=profile, series=series, range=daily_range(series))
