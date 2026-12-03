"""A wish's price history — what its page said each time someone looked, and
prices entered by hand — with "Check now" to take another reading and a way
to add or remove a price by hand. Thin: parse, authorise, delegate."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse
from sqlalchemy import select

from igab.ai import web
from igab.ai.people import person_name
from igab.api.route import CommitRoute
from igab.api.v1.schemas.wishlist import HandPriceIn, PageSnapshotOut, RemovedPrice
from igab.db.models import Budget, PageSnapshot, User, WishlistItem
from igab.dependencies import (
    BudgetAccess,
    CurrentUser,
    get_change_recorder,
    get_settings_service,
    get_wishlist_service,
)
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.guide.wishlist_service import WishlistService
from igab.services import web_reader
from igab.services.change_log import ChangeRecorder
from igab.services.change_log import snapshot as change_snapshot
from igab.services.page_snapshots import PageSnapshotService, media_type
from igab.services.settings_service import SettingsService
from igab.utils.clock import client_day

router = APIRouter(route_class=CommitRoute)

WishlistDep = Annotated[WishlistService, Depends(get_wishlist_service)]
SettingsDep = Annotated[SettingsService, Depends(get_settings_service)]
Recorder = Annotated[ChangeRecorder, Depends(get_change_recorder)]


def _out(reading: PageSnapshot, names: dict[uuid.UUID, str] | None = None) -> PageSnapshotOut:
    return PageSnapshotOut(
        id=reading.id,
        url=reading.url,
        final_url=reading.final_url,
        title=reading.title,
        price=reading.price,
        currency=reading.currency,
        via=reading.via,
        source=reading.source,
        has_screenshot=reading.screenshot_path is not None,
        seen_at=reading.seen_at,
        seen_on=reading.seen_on,
        note=reading.note,
        user_name=(names or {}).get(reading.user_id) if reading.user_id else None,
    )


async def _names(service: WishlistService, snapshots: list[PageSnapshot]) -> dict[uuid.UUID, str]:
    ids = {s.user_id for s in snapshots if s.user_id}
    if not ids:
        return {}
    users = await service.session.execute(select(User).where(User.id.in_(ids)))
    return {u.id: person_name(u.display_name, u.email) for u in users.scalars()}


async def _wish(service: WishlistService, budget_id: uuid.UUID, item_id: uuid.UUID) -> WishlistItem:
    try:
        return await service.get_item(budget_id, item_id)
    except NotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e


async def _wish_url(service: WishlistService, budget_id: uuid.UUID, item_id: uuid.UUID) -> str:
    wish = await _wish(service, budget_id, item_id)
    if not wish.url:
        raise HTTPException(status.HTTP_409_CONFLICT, "This wish has no link to read.")
    return wish.url


@router.get("/{budget_id}/wishlist/{item_id}/readings", response_model=list[PageSnapshotOut])
async def list_readings(
    budget_id: BudgetAccess, item_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> list[PageSnapshotOut]:
    """The wish's whole price history, newest first: every kept reading of
    its page and every price entered by hand on it."""
    wish = await _wish(service, budget_id, item_id)
    seen = await PageSnapshotService(service.session).for_wishes(budget_id, [(wish.id, wish.url)])
    readings = seen.get(wish.id, [])
    names = await _names(service, readings)
    return [_out(s, names) for s in readings]


@router.post(
    "/{budget_id}/wishlist/{item_id}/prices",
    response_model=PageSnapshotOut,
    status_code=status.HTTP_201_CREATED,
)
async def add_price(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    payload: HandPriceIn,
    current_user: CurrentUser,
    service: WishlistDep,
    recorder: Recorder,
) -> PageSnapshotOut:
    """A price someone saw, entered by hand, in the budget's currency."""
    wish = await _wish(service, budget_id, item_id)
    budget = await service.session.get(Budget, budget_id)
    if budget is None:  # BudgetAccess has already found it
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Budget not found")
    try:
        added = await PageSnapshotService(service.session).add_by_hand(
            budget_id,
            wish.id,
            price=payload.price,
            currency=budget.currency_code,
            day=payload.seen_on,
            today=client_day(payload.client_today),
            utc_offset_minutes=payload.client_utc_offset,
            note=payload.note,
            user_id=current_user.id,
        )
    except InvariantViolation as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e
    await recorder.record(
        budget_id=budget_id,
        entity_type="wish_price",
        entity_id=added.id,
        action="create",
        after=change_snapshot("wish_price", added),
    )
    me = person_name(current_user.display_name, current_user.email)
    return _out(added, {current_user.id: me})


@router.delete("/{budget_id}/wishlist/{item_id}/prices/{snapshot_id}", response_model=RemovedPrice)
async def remove_price(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    snapshot_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    recorder: Recorder,
) -> RemovedPrice:
    """Remove a price entered by hand. A page's reading stays. The change it
    made comes back so the toast can offer Undo."""
    wish = await _wish(service, budget_id, item_id)
    try:
        removed = await PageSnapshotService(service.session).remove_by_hand(
            budget_id, wish.id, wish.url, snapshot_id
        )
    except NotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e
    except InvariantViolation as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    change = await recorder.record(
        budget_id=budget_id,
        entity_type="wish_price",
        entity_id=removed.id,
        action="delete",
        before=change_snapshot("wish_price", removed),
    )
    return RemovedPrice(change_id=change.id)


@router.post("/{budget_id}/wishlist/{item_id}/readings", response_model=PageSnapshotOut)
async def check_now(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    settings: SettingsDep,
) -> PageSnapshotOut:
    """Read the wish's page now and keep what it said. Refused, with the
    reason, while link reading is off or when the page cannot be read."""
    url = await _wish_url(service, budget_id, item_id)
    reader = await web_reader.reader_of_saved(settings, url)
    if reader is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Reading links is switched off in System → AI."
        )
    # Nothing is held while the page loads, which can take half a minute.
    await service.session.commit()
    try:
        page, loaded = await reader.visit(url)
    except web.Refused as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    snapshot = await PageSnapshotService(service.session).record(
        budget_id, url, page, loaded, source="check", user_id=current_user.id
    )
    return _out(snapshot)


@router.get("/{budget_id}/page-snapshots/{snapshot_id}/screenshot")
async def screenshot(
    budget_id: BudgetAccess,
    snapshot_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
) -> FileResponse:
    snapshots = PageSnapshotService(service.session)
    try:
        snapshot = await snapshots.get(budget_id, snapshot_id)
    except NotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e
    path = snapshots.screenshot_file(snapshot)
    if path is None or snapshot.screenshot_path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No picture was kept of that page.")
    return FileResponse(path=path, media_type=media_type(snapshot.screenshot_path))
