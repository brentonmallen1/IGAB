"""Readings of a wish's page — what it said each time someone looked — and
the "Check now" that takes another. Thin: parse, authorise, delegate."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import FileResponse

from igab.ai import web
from igab.api.route import CommitRoute
from igab.api.v1.schemas.wishlist import PageSnapshotOut
from igab.db.models import PageSnapshot
from igab.dependencies import BudgetAccess, CurrentUser, get_settings_service, get_wishlist_service
from igab.domain.exceptions import NotFoundError
from igab.guide.wishlist_service import WishlistService
from igab.services import web_reader
from igab.services.page_snapshots import PageSnapshotService, media_type
from igab.services.settings_service import SettingsService

router = APIRouter(route_class=CommitRoute)

WishlistDep = Annotated[WishlistService, Depends(get_wishlist_service)]
SettingsDep = Annotated[SettingsService, Depends(get_settings_service)]


def _out(snapshot: PageSnapshot) -> PageSnapshotOut:
    return PageSnapshotOut(
        id=snapshot.id,
        url=snapshot.url,
        final_url=snapshot.final_url,
        title=snapshot.title,
        price=snapshot.price,
        currency=snapshot.currency,
        via=snapshot.via,
        source=snapshot.source,
        has_screenshot=snapshot.screenshot_path is not None,
        seen_at=snapshot.seen_at,
    )


async def _wish_url(service: WishlistService, budget_id: uuid.UUID, item_id: uuid.UUID) -> str:
    try:
        wish = await service.get_item(budget_id, item_id)
    except NotFoundError as e:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(e)) from e
    if not wish.url:
        raise HTTPException(status.HTTP_409_CONFLICT, "This wish has no link to read.")
    return wish.url


@router.get("/{budget_id}/wishlist/{item_id}/readings", response_model=list[PageSnapshotOut])
async def list_readings(
    budget_id: BudgetAccess, item_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> list[PageSnapshotOut]:
    """Every kept reading of the wish's page, newest first."""
    url = await _wish_url(service, budget_id, item_id)
    seen = await PageSnapshotService(service.session).by_link(budget_id, [url])
    return [_out(s) for s in seen.get(web.link_key(url) or "", [])]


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
