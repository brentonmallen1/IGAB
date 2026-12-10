"""Reading a house's estimated value from RealtyAPI, and serving what was read.

A check of one house asks each chosen site in turn (`providers.PROVIDERS`),
keeps every estimator's figure in its own series (`AssetValuation`), keeps
each site's facts and history (`PropertyProfile.details`), and records the
estimators blended as the budget chose — median or mean
(`domain.valuations.blend_on`) — into the asset's value register. The
register is what net worth reads, so the blended figure is what moves it.

Rules, each pinned by a test:

- **A site that fails does not sink the others.** Its outcome is kept on its
  own (`provider_status`) and the rest still land. `last_error` is set only
  when nothing landed at all.
- **The estimate never overwrites a figure typed by hand on the same day.**
  A person who entered today's appraisal meant it; the estimate waits for
  tomorrow. On any other day the newest point wins, as it always has.
- **Backfill fills the chart and net worth, never the register.** Zillow's
  ten years and Realtor.com's five reach `AssetValuation` only. Net worth
  reads their blend from the day the house was bought (`Asset.acquired_on`,
  filled from the last sale when empty) to its first register point
  (`tracking_start.stated_values`); before the purchase, nothing.
- **Credits are not spent blind.** A check that the last-seen balance cannot
  cover is refused before a request is made — for a week after that balance
  was read. After that the balance may have renewed, and the only way to
  learn so is to ask.
- **The next check moves whatever happened**, as the price watch's does: a
  house whose page fails every day is not asked every hour.

Who records what: Check now records the register point it writes, so ⌘Z
takes it back (`services/asset_values.record_value_point`). The scheduled
run does not — it is not something a person did, and is named as an
exclusion at the job (`tasks/property_valuations.py`).
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Literal

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from igab.config import settings as app_config
from igab.db.models import (
    Asset,
    AssetValuation,
    AssetValueSnapshot,
    PropertyProfile,
    PropertyValuationSettings,
)
from igab.domain.dates import CHECK_CADENCES, CheckCadence, first_check_on, next_check_on
from igab.domain.valuations import (
    BLEND_METHODS,
    DEFAULT_BLEND,
    ESTIMATE_SOURCE,
    BlendMethod,
    CountedSeries,
    ValuePoint,
    blend_method,
    blend_on,
    blended_series,
)
from igab.integrations.realtyapi.client import RealtyAPIClient, RealtyAPIError
from igab.integrations.realtyapi.parsers import (
    PropertyDetails,
    ProviderReading,
    last_sale,
    parse_realtor,
    parse_redfin_avm,
    parse_redfin_lookup,
    parse_zillow_chart,
    parse_zillow_property,
    stored_details,
)
from igab.integrations.realtyapi.providers import (
    PROVIDER_KEYS,
    PROVIDERS,
    ProviderKey,
    check_cost,
)
from igab.repositories.property_filters import IS_TRACKED_HOUSE
from igab.services import secrets
from igab.services.tracking_start import counted_by_asset

DEFAULT_CADENCE = "monthly"
#: How long a low balance is believed before asking again (module docstring).
CREDITS_TRUSTED_FOR = timedelta(days=7)

NO_KEY = (
    "No RealtyAPI key. Add one in Settings → Property values, or set REALTY_API_KEY on the server."
)


class CheckRefused(Exception):
    """A check that was not attempted; the text says why and is shown."""


# ── settings ─────────────────────────────────────────────────────────────────


async def get_settings(session: AsyncSession, budget_id: uuid.UUID) -> PropertyValuationSettings:
    """The budget's row, or an unsaved one holding the defaults."""
    row = await session.scalar(
        select(PropertyValuationSettings).where(PropertyValuationSettings.budget_id == budget_id)
    )
    if row is not None:
        return row
    return PropertyValuationSettings(
        budget_id=budget_id,
        cadence=DEFAULT_CADENCE,
        providers=list(PROVIDER_KEYS),
        blend=DEFAULT_BLEND,
    )


async def ensure_settings(session: AsyncSession, budget_id: uuid.UUID) -> PropertyValuationSettings:
    """The budget's row, made with the defaults if it has none. Unrecorded on
    purpose (see `change_log.ENTITY_MODELS["property_settings"]`): making the
    row changes nothing anyone sees — it holds the defaults already served."""
    row = await get_settings(session, budget_id)
    if row not in session:
        session.add(row)
        await session.flush()
    return row


KeySource = Literal["budget", "environment", "none"]


def key_source(row: PropertyValuationSettings) -> KeySource:
    """'budget' | 'environment' | 'none' — which key a check would use."""
    if row.api_key_encrypted:
        return "budget"
    if app_config.REALTY_API_KEY.strip():
        return "environment"
    return "none"


def api_key(row: PropertyValuationSettings) -> str | None:
    if row.api_key_encrypted:
        return secrets.decrypt(row.api_key_encrypted)
    return app_config.REALTY_API_KEY.strip() or None


def chosen_providers(row: PropertyValuationSettings) -> list[ProviderKey]:
    """The row's sites, in the registry's order, unknown keys dropped."""
    picked = set(row.providers or [])
    return [p for p in PROVIDER_KEYS if p in picked]


async def tracked_houses(session: AsyncSession, budget_id: uuid.UUID) -> int:
    """Houses a scheduled check would read — the cost estimate's multiplier."""
    return int(
        await session.scalar(
            select(func.count())
            .select_from(PropertyProfile)
            .join(Asset, Asset.id == PropertyProfile.asset_id)
            .where(Asset.budget_id == budget_id, IS_TRACKED_HOUSE)
        )
        or 0
    )


async def bring_checks_forward(session: AsyncSession, budget_id: uuid.UUID, today: date) -> None:
    """A changed cadence starts again from tomorrow, as a wishlist item's
    does (`first_check_on`): monthly to daily must not wait out the month."""
    cadence = cadence_of(await get_settings(session, budget_id))
    due = first_check_on(cadence, today)
    profiles = await session.scalars(
        select(PropertyProfile)
        .join(Asset, Asset.id == PropertyProfile.asset_id)
        .where(Asset.budget_id == budget_id, IS_TRACKED_HOUSE)
    )
    for profile in profiles:
        profile.next_check_on = due


def forget_site_ids(profile: PropertyProfile) -> None:
    """A new address is another house as far as the sites know: drop the
    ids found for the old one, its pages, and the one-time history flag, so
    the next check looks the new one up and backfills it. The readings
    already stored stay — they are what the asset was worth then."""
    profile.zpid = None
    profile.redfin_property_id = None
    profile.redfin_listing_id = None
    profile.backfilled_at = None
    profile.details = None
    profile.provider_status = {}


# ── the check ────────────────────────────────────────────────────────────────


@dataclass
class CheckResult:
    landed: list[str] = field(default_factory=list)
    failed: dict[str, str] = field(default_factory=dict)


def credits_refusal(row: PropertyValuationSettings, cost: int, now: datetime) -> str | None:
    """Why a check costing `cost` should not be tried, or None."""
    if row.credits_remaining is None or row.credits_seen_at is None:
        return None
    if now - row.credits_seen_at > CREDITS_TRUSTED_FOR:
        return None
    if row.credits_remaining >= cost:
        return None
    return (
        f"This check needs {cost} RealtyAPI credits and the account has "
        f"{row.credits_remaining} left. Checks start again when the credits renew."
    )


def _record_failure(
    result: CheckResult,
    status: dict,
    failed: list[ProviderKey],
    exc: RealtyAPIError,
    now: datetime,
) -> None:
    for site in failed:
        result.failed[site] = str(exc)
        status[site] = {"ok": False, "error": str(exc), "at": now.isoformat()}


def _linked(profile: PropertyProfile, site: str) -> bool:
    """Whether a site's one-time step is done for this house: Zillow's
    history pulled, Redfin's ids found. Realtor has none."""
    if site == "zillow":
        return profile.backfilled_at is not None
    if site == "redfin":
        return bool(profile.redfin_property_id and profile.redfin_listing_id)
    return True


def link_cost_due(profile: PropertyProfile, sites: list[ProviderKey]) -> int:
    """Credits this house's next check spends on one-time steps not yet done."""
    return sum(PROVIDERS[s].once for s in sites if not _linked(profile, s))


async def _read_site(
    client: RealtyAPIClient, site: str, profile: PropertyProfile, backfill: bool
) -> ProviderReading:
    """One site's reading for the house, resolving and caching its ids."""
    if site == "zillow":
        reading = parse_zillow_property(await client.zillow_property(profile.address))
        zpid = reading.ids.get("zpid")
        if zpid:
            profile.zpid = zpid
        if backfill and zpid:
            for kind, which in (("value", "zestimate_history"), ("rent", "rent_zestimate_history")):
                try:
                    points = parse_zillow_chart(await client.zillow_chart(zpid, which))
                except RealtyAPIError:
                    # A house with no rent estimate has no rent chart; the
                    # value reading still stands.
                    if kind == "value":
                        raise
                    continue
                reading.history.extend((kind, "zillow", p) for p in points)
        return reading
    if site == "redfin":
        if not _linked(profile, "redfin"):
            found = parse_redfin_lookup(await client.redfin_lookup(profile.address))
            profile.redfin_property_id, profile.redfin_listing_id = found
        property_id = profile.redfin_property_id or ""
        listing_id = profile.redfin_listing_id or ""
        return parse_redfin_avm(await client.redfin_avm(property_id, listing_id))
    if site == "realtor":
        return parse_realtor(await client.realtor_property(profile.address))
    raise ValueError(f"unknown site {site!r}")


async def _store_points(
    session: AsyncSession, asset_id: uuid.UUID, rows: list[tuple[str, str, ValuePoint]]
) -> None:
    """Upsert (kind, estimator, point) rows — a day's second reading
    replaces its first."""
    if not rows:
        return
    latest: dict[tuple[str, str, date], Decimal] = {}
    for kind, estimator, point in rows:
        latest[(kind, estimator, point.date)] = point.value
    stmt = insert(AssetValuation).values(
        [
            {"asset_id": asset_id, "kind": k, "estimator": e, "date": d, "value": v}
            for (k, e, d), v in latest.items()
        ]
    )
    await session.execute(
        stmt.on_conflict_do_update(
            constraint="uq_asset_valuation_day", set_={"value": stmt.excluded.value}
        )
    )


async def value_series(
    session: AsyncSession, asset_id: uuid.UUID, kind: str = "value"
) -> dict[str, list[ValuePoint]]:
    rows = await session.execute(
        select(AssetValuation.estimator, AssetValuation.date, AssetValuation.value)
        .where(AssetValuation.asset_id == asset_id, AssetValuation.kind == kind)
        .order_by(AssetValuation.estimator, AssetValuation.date)
    )
    out: dict[str, list[ValuePoint]] = defaultdict(list)
    for estimator, day, value in rows:
        out[estimator].append(ValuePoint(day, value))
    return dict(out)


async def check_property(
    session: AsyncSession,
    asset: Asset,
    profile: PropertyProfile,
    row: PropertyValuationSettings,
    *,
    today: date,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> CheckResult:
    """Read every chosen site for one house and store what landed. Raises
    `CheckRefused` before any request when there is no key or too few
    credits; a site's own failure is kept, not raised. Does not record to
    the change log and does not write the register — `estimate_to_record`
    and its caller do, so Check now and the scheduled run differ only in that step."""
    now = now or datetime.now(UTC)
    key = api_key(row)
    if key is None:
        raise CheckRefused(NO_KEY)
    sites = chosen_providers(row)
    if not sites:
        raise CheckRefused("No sites are chosen in Settings → Property values.")
    backfill = profile.backfilled_at is None
    cost = check_cost(sites) + link_cost_due(profile, sites)
    if (refusal := credits_refusal(row, cost, now)) is not None:
        raise CheckRefused(refusal)

    result = CheckResult()
    points: list[tuple[str, str, ValuePoint]] = []
    details = dict(profile.details or {})
    status = dict(profile.provider_status or {})
    async with RealtyAPIClient(key, transport=transport) as client:
        for i, site in enumerate(sites):
            try:
                reading = await _read_site(client, site, profile, backfill)
            except RealtyAPIError as exc:
                # An account with no credits answers every site the same way,
                # and may bill each asking; the rest are not asked.
                out_of_credits = exc.kind == "credits"
                _record_failure(result, status, sites[i:] if out_of_credits else [site], exc, now)
                if out_of_credits:
                    break
                continue
            result.landed.append(site)
            status[site] = {"ok": True, "error": None, "at": now.isoformat()}
            points.extend(("value", e, ValuePoint(today, v)) for e, v in reading.values.items())
            points.extend(("rent", e, ValuePoint(today, v)) for e, v in reading.rents.items())
            points.extend(reading.history)
            if reading.details is not None:
                details[site] = reading.details.model_dump(mode="json")
        if client.credits is not None:
            row.credits_limit = client.credits.limit
            row.credits_remaining = client.credits.remaining
            row.credits_seen_at = now

    await _store_points(session, asset.id, points)
    _keep_details(asset, profile, details, today)
    profile.provider_status = status
    profile.last_checked_at = now
    profile.next_check_on = next_check_on(cadence_of(row), today)
    if result.landed:
        profile.last_error = None
        profile.last_error_at = None
        # Only Zillow's ten years are the one-time history. A house first
        # checked without Zillow is still owed them when Zillow is chosen.
        if backfill and "zillow" in result.landed:
            profile.backfilled_at = now
    else:
        profile.last_error = next(iter(result.failed.values()), "Nothing could be read.")
        profile.last_error_at = now
    await session.flush()
    return result


HAND_POINT_KEPT = "A value was entered by hand today, so today's estimate was not recorded over it."


async def estimate_to_record(
    session: AsyncSession, asset: Asset, today: date, result: CheckResult
) -> tuple[Decimal | None, str | None]:
    """The blended estimate to record in the register today, by the
    budget's chosen method, or why not: no site answered this check (older
    readings would be recorded as today's), there is no live estimate, or a
    person typed today's value by hand."""
    if not result.landed:
        return None, None
    row = await get_settings(session, asset.budget_id)
    estimate = blend_on(await value_series(session, asset.id), today, method=blend_of(row))
    if estimate is None:
        return None, None
    hand = await session.scalar(
        select(AssetValueSnapshot.id).where(
            AssetValueSnapshot.asset_id == asset.id,
            AssetValueSnapshot.date == today,
            AssetValueSnapshot.source != ESTIMATE_SOURCE,
        )
    )
    if hand is not None:
        return None, HAND_POINT_KEPT
    return estimate, None


# ── what is served ───────────────────────────────────────────────────────────


@dataclass
class PropertyView:
    profile: PropertyProfile | None
    series: dict[str, dict[str, list[ValuePoint]]]
    #: The budget's method — the line that is recorded — and both lines.
    blend: BlendMethod
    blends: dict[BlendMethod, list[ValuePoint]]
    details: PropertyDetails | None
    #: What net worth reads for the house and how it begins; None with no
    #: purchase date or no estimate history (`tracking_start.counted_by_asset`).
    counted: CountedSeries | None


async def property_view(session: AsyncSession, asset: Asset) -> PropertyView:
    profile = await session.scalar(
        select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
    )
    values = await value_series(session, asset.id, "value")
    rents = await value_series(session, asset.id, "rent")
    stored = (profile.details if profile is not None else None) or {}
    details = stored_details(stored) if stored else None
    return PropertyView(
        profile=profile,
        series={"value": values, "rent": rents},
        blend=blend_of(await get_settings(session, asset.budget_id)),
        blends={m: blended_series(values, method=m) for m in BLEND_METHODS},
        details=details,
        counted=(
            await counted_by_asset(session, asset.budget_id, {asset.id: asset.acquired_on})
        ).get(asset.id)
        if asset.acquired_on is not None
        else None,
    )


def _keep_details(asset: Asset, profile: PropertyProfile, details: dict, today: date) -> None:
    """Store the sites' pages, and the purchase date from the last sale
    when the house has none. Filled once and never over a date a person
    gave: net worth counts the estimate history from it."""
    profile.details = details
    if asset.acquired_on is None and details:
        asset.acquired_on = last_sale(stored_details(details), today)


def cadence_of(row: PropertyValuationSettings) -> CheckCadence:
    """The row's cadence, read as one of `CHECK_CADENCES` — "off" for
    anything else, so a bad value stops checks rather than spending."""
    return next((c for c in CHECK_CADENCES if c == row.cadence), "off")


def blend_of(row: PropertyValuationSettings) -> BlendMethod:
    return blend_method(row.blend)


def provider_catalog() -> list[dict]:
    return [
        {
            "key": p.key,
            "label": p.label,
            "estimators": list(p.estimators),
            "per_check": p.per_check,
            "once": p.once,
        }
        for p in PROVIDERS.values()
    ]
