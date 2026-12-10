"""Property values read from RealtyAPI: the budget's settings, a house's
address, Check now, and the readings served for the house's page.

Change log: the cadence and sites are recorded as updates; a house's address
and tracking switch are recorded (a hard row, so undoing the first address
removes it); Check now records the register point it writes. Two named
exclusions:

- **The key** (`PUT/DELETE …/settings/key`). A credential — a log entry
  could neither put a removed key back nor should it hold one. Same rule as
  bank connections.
- **The readings** a check stores (`AssetValuation`, the profile's
  bookkeeping). Nobody removes a reading, and undoing Check now takes back
  what it changed in the budget — the register point — not what a site said.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select

from igab.api.route import CommitRoute
from igab.api.v1.schemas.base import ClientDated
from igab.api.v1.schemas.property_valuation import (
    BlendsOut,
    EstimatorSeriesOut,
    NetWorthStartOut,
    PropertyCheckOut,
    PropertyKeyUpdate,
    PropertyOut,
    PropertyProfileOut,
    PropertyProfileUpdate,
    PropertyValuationSettingsOut,
    PropertyValuationSettingsUpdate,
    ProviderOut,
    ProviderStatusOut,
    ValuePointOut,
)
from igab.db.models import Asset, PropertyProfile
from igab.dependencies import BudgetAccess, CurrentUser, SessionDep, get_change_recorder
from igab.domain.exceptions import CheckRefused
from igab.domain.valuations import ESTIMATE_SOURCE, ValuePoint
from igab.integrations.realtyapi.providers import (
    ESTIMATOR_LABELS,
    check_cost,
    monthly_cost,
)
from igab.repositories.asset_repo import AssetRepository
from igab.services import property_valuations as pv
from igab.services import secrets
from igab.services.asset_values import record_derived_move, record_value_point
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.utils.clock import recorded_on, today_server_local

router = APIRouter(route_class=CommitRoute)
SERIES_KINDS: tuple[Literal["value", "rent"], ...] = ("value", "rent")
Recorder = Annotated[ChangeRecorder, Depends(get_change_recorder)]


# ── settings ─────────────────────────────────────────────────────────────────


async def _settings_out(session, budget_id: uuid.UUID) -> PropertyValuationSettingsOut:
    row = await pv.get_settings(session, budget_id)
    providers = pv.chosen_providers(row)
    houses = await pv.tracked_houses(session, budget_id)
    return PropertyValuationSettingsOut(
        key_source=pv.key_source(row),
        store_key_problem=secrets.key_problem(),
        cadence=pv.cadence_of(row),
        providers=providers,
        blend=pv.blend_of(row),
        catalog=[ProviderOut(**p) for p in pv.provider_catalog()],
        estimator_labels=ESTIMATOR_LABELS,
        houses=houses,
        check_cost=check_cost(providers),
        monthly_cost=monthly_cost(providers, pv.cadence_of(row), houses),
        credits_limit=row.credits_limit,
        credits_remaining=row.credits_remaining,
        credits_seen_at=row.credits_seen_at,
    )


@router.get(
    "/{budget_id}/property-valuations/settings", response_model=PropertyValuationSettingsOut
)
async def get_property_settings(
    budget_id: BudgetAccess, current_user: CurrentUser, session: SessionDep
) -> PropertyValuationSettingsOut:
    return await _settings_out(session, budget_id)


@router.put(
    "/{budget_id}/property-valuations/settings", response_model=PropertyValuationSettingsOut
)
async def update_property_settings(
    budget_id: BudgetAccess,
    body: PropertyValuationSettingsUpdate,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> PropertyValuationSettingsOut:
    row = await pv.ensure_settings(session, budget_id)
    before = snapshot("property_settings", row)
    if body.cadence is not None:
        row.cadence = body.cadence
    if body.providers is not None:
        row.providers = sorted(set(body.providers))
    if body.blend is not None:
        row.blend = body.blend
    if row.cadence != before["cadence"]:
        await pv.bring_checks_forward(session, budget_id, today_server_local())
    after = snapshot("property_settings", row)
    if snapshots_match(after, before):
        await recorder.record(
            budget_id=budget_id,
            entity_type="property_settings",
            entity_id=row.id,
            action="update",
            before=before,
            after=after,
        )
    await session.flush()
    return await _settings_out(session, budget_id)


@router.put(
    "/{budget_id}/property-valuations/settings/key",
    response_model=PropertyValuationSettingsOut,
)
async def set_property_key(
    budget_id: BudgetAccess,
    body: PropertyKeyUpdate,
    current_user: CurrentUser,
    session: SessionDep,
) -> PropertyValuationSettingsOut:
    """Unrecorded: a credential (module docstring)."""
    problem = secrets.key_problem()
    if problem is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=problem)
    row = await pv.ensure_settings(session, budget_id)
    row.api_key_encrypted = secrets.encrypt(body.api_key.strip())
    await session.flush()
    return await _settings_out(session, budget_id)


@router.delete(
    "/{budget_id}/property-valuations/settings/key",
    response_model=PropertyValuationSettingsOut,
)
async def clear_property_key(
    budget_id: BudgetAccess, current_user: CurrentUser, session: SessionDep
) -> PropertyValuationSettingsOut:
    """Unrecorded: a credential (module docstring)."""
    row = await pv.get_settings(session, budget_id)
    if row in session:
        row.api_key_encrypted = None
        await session.flush()
    return await _settings_out(session, budget_id)


# ── a house ──────────────────────────────────────────────────────────────────

#: The one check on an address. The asset dialog shows this text, rather than
#: repeating the rule: it used to test the length itself as well.
MIN_ADDRESS = 5
ADDRESS_TOO_SHORT = "Give the whole address: street, city, state and ZIP."


async def _house(session, budget_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    asset = await AssetRepository(session).get(asset_id)
    if asset is None or asset.budget_id != budget_id or asset.is_deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    return asset


def _points(points: list[ValuePoint]) -> list[ValuePointOut]:
    return [ValuePointOut(date=p.date, value=p.value) for p in points]


async def _property_out(session, asset: Asset) -> PropertyOut:
    view = await pv.property_view(session, asset)
    profile = view.profile
    series = [
        EstimatorSeriesOut(
            estimator=estimator,
            label=ESTIMATOR_LABELS.get(estimator, estimator.replace("_", " ").title()),
            kind=kind,
            points=_points(points),
        )
        for kind in SERIES_KINDS
        for estimator, points in sorted(view.series[kind].items())
    ]
    return PropertyOut(
        profile=(
            PropertyProfileOut(
                address=profile.address,
                enabled=profile.enabled,
                next_check_on=profile.next_check_on,
                last_checked_at=profile.last_checked_at,
                last_error=profile.last_error,
                last_error_at=profile.last_error_at,
                provider_status={
                    site: ProviderStatusOut.model_validate(state)
                    for site, state in (profile.provider_status or {}).items()
                },
                backfilled_at=profile.backfilled_at,
            )
            if profile is not None
            else None
        ),
        series=series,
        blend=view.blend,
        blends=BlendsOut(median=_points(view.blends["median"]), mean=_points(view.blends["mean"])),
        details=view.details,
        net_worth_start=(
            NetWorthStartOut(
                counted_from=view.counted.counted_from,
                estimates_begin=view.counted.estimates_begin,
                paid=view.counted.paid,
            )
            if view.counted is not None
            else None
        ),
    )


@router.get("/{budget_id}/assets/{asset_id}/property", response_model=PropertyOut)
async def get_property(
    budget_id: BudgetAccess, asset_id: uuid.UUID, current_user: CurrentUser, session: SessionDep
) -> PropertyOut:
    return await _property_out(session, await _house(session, budget_id, asset_id))


@router.put("/{budget_id}/assets/{asset_id}/property", response_model=PropertyOut)
async def set_property(
    budget_id: BudgetAccess,
    asset_id: uuid.UUID,
    body: PropertyProfileUpdate,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> PropertyOut:
    """Give a house its address and switch tracking on or off. Saving never
    reads anything: the first check is the next scheduled run, or Check now."""
    asset = await _house(session, budget_id, asset_id)
    if asset.asset_type != "property":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Only a property's value can be read online.",
        )
    # The settings row is what a scheduled run joins on; make it now so a
    # house tracked under the defaults is not invisible to the job.
    await pv.ensure_settings(session, budget_id)
    address = " ".join(body.address.split())
    if len(address) < MIN_ADDRESS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=ADDRESS_TOO_SHORT
        )
    profile = await session.scalar(
        select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
    )
    if profile is None:
        profile = PropertyProfile(asset_id=asset.id, address=address, enabled=body.enabled)
        session.add(profile)
        await session.flush()
        await recorder.record(
            budget_id=budget_id,
            entity_type="property_profile",
            entity_id=profile.id,
            action="create",
            after=snapshot("property_profile", profile),
        )
        return await _property_out(session, asset)
    before = snapshot("property_profile", profile)
    if address != profile.address:
        # Another house, as far as the sites know: their ids and the
        # one-time history belong to the old address.
        pv.forget_site_ids(profile)
        profile.address = address
    profile.enabled = body.enabled
    after = snapshot("property_profile", profile)
    if snapshots_match(after, before):
        await recorder.record(
            budget_id=budget_id,
            entity_type="property_profile",
            entity_id=profile.id,
            action="update",
            before=before,
            after=after,
        )
    await session.flush()
    return await _property_out(session, asset)


@router.post("/{budget_id}/assets/{asset_id}/property/check", response_model=PropertyCheckOut)
async def check_property_now(
    budget_id: BudgetAccess,
    asset_id: uuid.UUID,
    body: ClientDated,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> PropertyCheckOut:
    """Read the house now. The readings are kept whatever happens; the
    estimate recorded into the register is recorded in the change log, so
    ⌘Z takes it back."""
    asset = await _house(session, budget_id, asset_id)
    profile = await session.scalar(
        select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
    )
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Give the house an address first."
        )
    row = await pv.ensure_settings(session, budget_id)
    today = recorded_on(None, body.client_today)
    asset_before = snapshot("asset", asset)
    try:
        result = await pv.check_property(
            session, asset, profile, row, today=today, now=datetime.now(UTC)
        )
    except CheckRefused as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except secrets.SimpleFINKeyMismatch as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    estimate, note = await pv.estimate_to_record(session, asset, today, result)
    # One batch: a purchase date filled from the last sale and the point
    # recorded undo together, as the one press they came from.
    with recorder.batch():
        await record_derived_move(recorder, budget_id, asset, asset_before)
        if estimate is not None:
            await record_value_point(
                AssetRepository(session),
                recorder,
                budget_id,
                asset,
                today,
                estimate,
                source=ESTIMATE_SOURCE,
            )
    out = await _property_out(session, asset)
    return PropertyCheckOut(
        **out.model_dump(),
        landed=result.landed,
        failed=result.failed,
        recorded_value=estimate,
        register_note=note,
    )
