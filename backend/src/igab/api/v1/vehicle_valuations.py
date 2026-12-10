"""Cars' values read from CarAPI: the budget's settings, a car's
description, Check now, and the readings served for its page.

Recording follows the house's endpoints (`api/v1/property_valuations.py`):
settings and a car's description are recorded for undo, the key never is
(a credential), and Check now records the register point it writes.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select

from igab.api.route import CommitRoute
from igab.api.v1.schemas.base import ClientDated
from igab.api.v1.schemas.property_valuation import EstimatorSeriesOut, ValuePointOut
from igab.api.v1.schemas.vehicle_valuation import (
    FIRST_YEAR,
    RangePointOut,
    VehicleCheckOut,
    VehicleDecodedOut,
    VehicleKeyUpdate,
    VehicleOut,
    VehicleProfileOut,
    VehicleProfileUpdate,
    VehicleValuationSettingsOut,
    VehicleValuationSettingsUpdate,
)
from igab.db.models import Asset, VehicleProfile, VehicleValuationSettings
from igab.dependencies import BudgetAccess, CurrentUser, SessionDep, get_change_recorder
from igab.domain.dates import monthly_spend
from igab.domain.exceptions import CheckRefused
from igab.domain.valuations import ESTIMATE_SOURCE
from igab.domain.vin import VinRefused, read_vin
from igab.integrations.carapi.client import CHECK_COST, SUPPORTED_LIST_URL, CarAPIError
from igab.repositories.asset_repo import AssetRepository
from igab.services import secrets
from igab.services import vehicle_valuations as vv
from igab.services.asset_values import record_value_point
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.utils.clock import recorded_on, today_server_local

router = APIRouter(route_class=CommitRoute)
Recorder = Annotated[ChangeRecorder, Depends(get_change_recorder)]


# ── settings ─────────────────────────────────────────────────────────────────


async def _settings_out(session, budget_id: uuid.UUID) -> VehicleValuationSettingsOut:
    row = await vv.get_settings(session, budget_id)
    cars = await vv.tracked_cars(session, budget_id)
    return VehicleValuationSettingsOut(
        key_source=vv.key_source(row),
        store_key_problem=secrets.key_problem(),
        cadence=vv.cadence_of(row),
        cars=cars,
        check_cost=CHECK_COST,
        monthly_cost=monthly_spend(CHECK_COST, vv.cadence_of(row), cars),
        credits_remaining=row.credits_remaining,
        credits_renew_at=row.credits_renew_at,
        credits_seen_at=row.credits_seen_at,
        supported_list_url=SUPPORTED_LIST_URL,
    )


@router.get("/{budget_id}/vehicle-valuations/settings", response_model=VehicleValuationSettingsOut)
async def get_vehicle_settings(
    budget_id: BudgetAccess, current_user: CurrentUser, session: SessionDep
) -> VehicleValuationSettingsOut:
    return await _settings_out(session, budget_id)


@router.put("/{budget_id}/vehicle-valuations/settings", response_model=VehicleValuationSettingsOut)
async def update_vehicle_settings(
    budget_id: BudgetAccess,
    body: VehicleValuationSettingsUpdate,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> VehicleValuationSettingsOut:
    row = await vv.ensure_settings(session, budget_id)
    before = snapshot("vehicle_settings", row)
    if body.cadence is not None:
        row.cadence = body.cadence
    if row.cadence != before["cadence"]:
        await vv.bring_checks_forward(session, budget_id, today_server_local())
    after = snapshot("vehicle_settings", row)
    if snapshots_match(after, before):
        await recorder.record(
            budget_id=budget_id,
            entity_type="vehicle_settings",
            entity_id=row.id,
            action="update",
            before=before,
            after=after,
        )
    await session.flush()
    return await _settings_out(session, budget_id)


@router.put(
    "/{budget_id}/vehicle-valuations/settings/key", response_model=VehicleValuationSettingsOut
)
async def set_vehicle_key(
    budget_id: BudgetAccess, body: VehicleKeyUpdate, current_user: CurrentUser, session: SessionDep
) -> VehicleValuationSettingsOut:
    """Unrecorded: a credential."""
    problem = secrets.key_problem()
    if problem is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=problem)
    row = await vv.ensure_settings(session, budget_id)
    row.api_key_encrypted = secrets.encrypt(body.api_key.strip())
    await session.flush()
    return await _settings_out(session, budget_id)


@router.delete(
    "/{budget_id}/vehicle-valuations/settings/key", response_model=VehicleValuationSettingsOut
)
async def clear_vehicle_key(
    budget_id: BudgetAccess, current_user: CurrentUser, session: SessionDep
) -> VehicleValuationSettingsOut:
    """Unrecorded: a credential."""
    row = await vv.get_settings(session, budget_id)
    if row in session:
        row.api_key_encrypted = None
        await session.flush()
    return await _settings_out(session, budget_id)


# ── a car ────────────────────────────────────────────────────────────────────

NOT_A_CAR = "Only a vehicle's value can be read from CarAPI."
NO_DECODED_YEAR = (
    "CarAPI decoded the VIN but not its model year. Give the year, make and model instead."
)
#: The typed year's floor is the schema's; a decoded one meets the same.
TOO_OLD = f"CarAPI values cars from {FIRST_YEAR} on."


async def _car(session, budget_id: uuid.UUID, asset_id: uuid.UUID) -> Asset:
    asset = await AssetRepository(session).get(asset_id)
    if asset is None or asset.budget_id != budget_id or asset.is_deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found")
    return asset


async def _vehicle_out(session, asset: Asset) -> VehicleOut:
    view = await vv.vehicle_view(session, asset)
    p = view.profile
    return VehicleOut(
        profile=(
            VehicleProfileOut(
                make=p.make,
                model=p.model,
                year=p.year,
                vin=p.vin,
                fuel=p.fuel,
                decoded=VehicleDecodedOut(**p.decoded) if p.decoded else None,
                odometer_miles=p.odometer_miles,
                odometer_on=p.odometer_on,
                enabled=p.enabled,
                next_check_on=p.next_check_on,
                last_checked_at=p.last_checked_at,
                last_error=p.last_error,
                last_error_at=p.last_error_at,
            )
            if p is not None
            else None
        ),
        series=[
            EstimatorSeriesOut(
                estimator=estimator,
                label=vv.ESTIMATOR_LABELS[estimator],
                kind="value",
                points=[ValuePointOut(date=x.date, value=x.value) for x in points],
            )
            for estimator, points in sorted(view.series.items())
        ],
        range=[RangePointOut(date=r.date, low=r.low, high=r.high) for r in view.range],
    )


@router.get("/{budget_id}/assets/{asset_id}/vehicle", response_model=VehicleOut)
async def get_vehicle(
    budget_id: BudgetAccess, asset_id: uuid.UUID, current_user: CurrentUser, session: SessionDep
) -> VehicleOut:
    return await _vehicle_out(session, await _car(session, budget_id, asset_id))


def _unprocessable(detail: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


#: A request refused before CarAPI is asked: no key, too few credits, or a
#: key this server cannot read.
REFUSED = (CheckRefused, secrets.SimpleFINKeyMismatch)


def _conflict(exc: Exception) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc))


async def _identity(
    body: VehicleProfileUpdate,
    profile: VehicleProfile | None,
    row: VehicleValuationSettings,
) -> dict[str, Any]:
    """The car's make, model, year, VIN, fuel and decode: typed, kept from
    the VIN already saved, or decoded from a new one."""
    raw_vin = (body.vin or "").strip()
    if not raw_vin:
        assert body.make and body.model and body.year  # the schema's rule
        return {
            "make": " ".join(body.make.split()),
            "model": " ".join(body.model.split()),
            "year": body.year,
            "vin": None,
            "fuel": None,
            "decoded": None,
        }
    try:
        vin = read_vin(raw_vin)
    except VinRefused as exc:
        raise _unprocessable(str(exc)) from exc
    if profile is not None and profile.vin == vin:
        return {
            "make": profile.make,
            "model": profile.model,
            "year": profile.year,
            "vin": vin,
            "fuel": profile.fuel,
            "decoded": profile.decoded,
        }
    try:
        decoded = await vv.decode_vin(row, vin)
    except REFUSED as exc:
        raise _conflict(exc) from exc
    except CarAPIError as exc:
        raise _unprocessable(str(exc)) from exc
    if decoded.year is None:
        raise _unprocessable(NO_DECODED_YEAR)
    if decoded.year < FIRST_YEAR:
        raise _unprocessable(TOO_OLD)
    return {
        "make": decoded.make,
        "model": decoded.model,
        "year": decoded.year,
        "vin": vin,
        "fuel": decoded.fuel,
        "decoded": decoded.details() or None,
    }


@router.put("/{budget_id}/assets/{asset_id}/vehicle", response_model=VehicleOut)
async def set_vehicle(
    budget_id: BudgetAccess,
    asset_id: uuid.UUID,
    body: VehicleProfileUpdate,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> VehicleOut:
    """Describe the car and switch tracking on or off. A new VIN is decoded
    here, once — one credit — and the car takes the decode's make, model,
    year and fuel; a VIN already saved is not decoded again. Nothing else is
    read: the first check is the next scheduled run, or Check now."""
    asset = await _car(session, budget_id, asset_id)
    if asset.asset_type != "vehicle":
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=NOT_A_CAR)
    # The scheduled run joins on the settings row; make it now.
    row = await vv.ensure_settings(session, budget_id)
    profile = await session.scalar(
        select(VehicleProfile).where(VehicleProfile.asset_id == asset.id)
    )
    try:
        identity = await _identity(body, profile, row)
    except HTTPException:
        # A decode that answered — even with a refusal — reported the credits
        # left on the settings row. Keep that, or the next pre-check works
        # from a stale balance and asks CarAPI again.
        await session.commit()
        raise
    if identity["year"] > today_server_local().year + 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="That model year has not been made yet.",
        )
    fields = {
        **identity,
        "odometer_miles": body.odometer_miles,
        "odometer_on": body.odometer_on if body.odometer_miles is not None else None,
        "enabled": body.enabled,
    }
    if profile is None:
        profile = VehicleProfile(asset_id=asset.id, **fields)
        session.add(profile)
        await session.flush()
        await recorder.record(
            budget_id=budget_id,
            entity_type="vehicle_profile",
            entity_id=profile.id,
            action="create",
            after=snapshot("vehicle_profile", profile),
        )
        return await _vehicle_out(session, asset)
    before = snapshot("vehicle_profile", profile)
    for name, value in fields.items():
        setattr(profile, name, value)
    after = snapshot("vehicle_profile", profile)
    if snapshots_match(after, before):
        await recorder.record(
            budget_id=budget_id,
            entity_type="vehicle_profile",
            entity_id=profile.id,
            action="update",
            before=before,
            after=after,
        )
    await session.flush()
    return await _vehicle_out(session, asset)


@router.post("/{budget_id}/assets/{asset_id}/vehicle/check", response_model=VehicleCheckOut)
async def check_vehicle_now(
    budget_id: BudgetAccess,
    asset_id: uuid.UUID,
    body: ClientDated,
    current_user: CurrentUser,
    session: SessionDep,
    recorder: Recorder,
) -> VehicleCheckOut:
    """Read the car now. The readings are kept whatever happens; the best
    case recorded into the register is recorded in the change log, so ⌘Z
    takes it back."""
    asset = await _car(session, budget_id, asset_id)
    profile = await session.scalar(
        select(VehicleProfile).where(VehicleProfile.asset_id == asset.id)
    )
    if profile is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="Give the car its make, model and year."
        )
    row = await vv.ensure_settings(session, budget_id)
    today = recorded_on(None, body.client_today)
    try:
        result = await vv.check_vehicle(
            session, asset, profile, row, today=today, now=datetime.now(UTC)
        )
    except REFUSED as exc:
        raise _conflict(exc) from exc
    estimate, note = await vv.estimate_to_record(session, asset, today, result)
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
    out = await _vehicle_out(session, asset)
    return VehicleCheckOut(
        **out.model_dump(),
        landed=list(result.landed),
        failed=result.failed,
        recorded_value=estimate,
        register_note=note,
    )
