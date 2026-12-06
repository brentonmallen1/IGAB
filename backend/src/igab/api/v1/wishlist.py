"""Wishlist endpoints — thin: parse, authorise, delegate, return.

Reads take the browser's `today`; writes carry it as `client_today`
(`ClientDated`). Pictures (PUT/GET …/{id}/picture) arrive with the dialogs.
"""

import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status

from igab.ai import web
from igab.api.route import CommitRoute
from igab.api.v1.schemas.base import ClientDated
from igab.api.v1.schemas.wishlist import (
    AttentionOut,
    BoughtIn,
    LetGoIn,
    PriorityIn,
    PriorityOut,
    SimilarIn,
    SimilarOut,
    TagIn,
    TagMergeIn,
    TagOut,
    WishCreate,
    WishlistResponse,
    WishlistSettingsOut,
    WishlistSettingsUpdate,
    WishOut,
    WishUpdate,
)
from igab.dependencies import (
    BudgetAccess,
    CurrentUser,
    get_settings_service,
    get_wishlist_service,
)
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.guide.wishlist_service import WishlistService
from igab.services import web_reader
from igab.services.settings_service import SettingsService

router = APIRouter(route_class=CommitRoute)

WishlistDep = Annotated[WishlistService, Depends(get_wishlist_service)]
SettingsDep = Annotated[SettingsService, Depends(get_settings_service)]
#: The browser's own date. Cool-off and every figure are answers about a
#: particular day; without it they were the server's, which is already
#: tomorrow every evening west of UTC.
Today = Annotated[date | None, Query()]


def _http(e: Exception) -> HTTPException:
    if isinstance(e, NotFoundError):
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e))


@router.get("/{budget_id}/wishlist", response_model=WishlistResponse)
async def get_wishlist(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    service: WishlistDep,
    today: Today = None,
    range: Literal["year", "all"] = Query("year"),
) -> WishlistResponse:
    return WishlistResponse.model_validate(await service.overview(budget_id, today, range))


@router.put("/{budget_id}/wishlist/settings", response_model=WishlistSettingsOut)
async def set_wishlist_settings(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: WishlistSettingsUpdate,
) -> WishlistSettingsOut:
    changes = payload.model_dump(exclude_none=True)
    return WishlistSettingsOut(**await service.set_settings(budget_id, changes))


@router.get("/{budget_id}/wishlist/attention", response_model=AttentionOut)
async def wishlist_attention(
    budget_id: BudgetAccess, current_user: CurrentUser, service: WishlistDep, today: Today = None
) -> AttentionOut:
    """Whether the menu shows a dot beside Wishlist for the person asking."""
    return AttentionOut(dot=await service.attention(budget_id, current_user.id, today))


@router.post("/{budget_id}/wishlist/similar", response_model=list[SimilarOut])
async def similar_items(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: SimilarIn,
    today: Today = None,
) -> list[SimilarOut]:
    """Items still wanted that look like what the add form holds."""
    rows = await service.similar(budget_id, payload.model_dump(), today)
    return [SimilarOut.model_validate(r) for r in rows]


# ── tags (declared before the item routes so `tags` never reads as an id) ──


@router.get("/{budget_id}/wishlist/tags", response_model=list[TagOut])
async def list_tags(
    budget_id: BudgetAccess, current_user: CurrentUser, service: WishlistDep
) -> list[TagOut]:
    return [TagOut.model_validate(t) for t in await service.list_tags(budget_id)]


@router.post("/{budget_id}/wishlist/tags", response_model=TagOut, status_code=201)
async def create_tag(
    budget_id: BudgetAccess, current_user: CurrentUser, service: WishlistDep, payload: TagIn
) -> TagOut:
    try:
        return TagOut.model_validate(await service.create_tag(budget_id, payload.name))
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.patch("/{budget_id}/wishlist/tags/{tag_id}", response_model=TagOut)
async def rename_tag(
    budget_id: BudgetAccess,
    tag_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: TagIn,
) -> TagOut:
    try:
        return TagOut.model_validate(await service.rename_tag(budget_id, tag_id, payload.name))
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/tags/{tag_id}/merge", response_model=TagOut)
async def merge_tag(
    budget_id: BudgetAccess,
    tag_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: TagMergeIn,
) -> TagOut:
    """Move this tag's items onto `into`, then delete this tag."""
    try:
        return TagOut.model_validate(await service.merge_tag(budget_id, tag_id, payload.into))
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.delete("/{budget_id}/wishlist/tags/{tag_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_tag(
    budget_id: BudgetAccess, tag_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> None:
    """Takes the tag off its items; the items stay."""
    try:
        await service.delete_tag(budget_id, tag_id)
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


# ── items ──


@router.post("/{budget_id}/wishlist", response_model=WishOut, status_code=201)
async def create_item(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    service: WishlistDep,
    settings: SettingsDep,
    payload: WishCreate,
) -> WishOut:
    try:
        data = payload.model_dump()
        if "owner_user_id" not in payload.model_fields_set:
            del data["owner_user_id"]  # left out: the person adding it
        out = WishOut.model_validate(
            await service.create(budget_id, data, added_by=current_user.id)
        )
        out.read_link = web.new_link(None, out.url) and await web_reader.reads_links(settings)
        return out
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.patch("/{budget_id}/wishlist/{item_id}", response_model=WishOut)
async def update_item(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    settings: SettingsDep,
    payload: WishUpdate,
) -> WishOut:
    try:
        before = (await service.get_item(budget_id, item_id)).url
        out = WishOut.model_validate(
            await service.update(budget_id, item_id, payload.model_dump(exclude_unset=True))
        )
        out.read_link = web.new_link(before, out.url) and await web_reader.reads_links(settings)
        return out
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.delete("/{budget_id}/wishlist/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_item(
    budget_id: BudgetAccess, item_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> None:
    try:
        await service.delete(budget_id, item_id)
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/{item_id}/bought", response_model=WishOut)
async def mark_bought(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: BoughtIn,
) -> WishOut:
    """It was bought. Nothing reaches the register."""
    try:
        return WishOut.model_validate(
            await service.bought(
                budget_id, item_id, on=payload.on, paid=payload.paid, today=payload.client_today
            )
        )
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/{item_id}/let-go", response_model=WishOut)
async def let_go(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: LetGoIn,
) -> WishOut:
    try:
        return WishOut.model_validate(
            await service.let_go(
                budget_id, item_id, reason=payload.reason, today=payload.client_today
            )
        )
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/{item_id}/put-back", response_model=WishOut)
async def put_back(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: ClientDated,
) -> WishOut:
    """Back on the list as if just added today, with a fresh cool-off of
    its original length."""
    try:
        return WishOut.model_validate(
            await service.put_back(budget_id, item_id, today=payload.client_today)
        )
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/{item_id}/priority", response_model=PriorityOut)
async def set_priority(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    payload: PriorityIn,
) -> PriorityOut:
    """Make it (or stop it being) its owner's priority. Setting one replaces
    the owner's current priority, named in `replaced`."""
    try:
        return PriorityOut.model_validate(
            await service.set_priority(
                budget_id, item_id, on=payload.on, today=payload.client_today
            )
        )
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.post("/{budget_id}/wishlist/{item_id}/noticed", status_code=status.HTTP_204_NO_CONTENT)
async def noticed(
    budget_id: BudgetAccess, item_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> None:
    """The item was opened; clears the opener's own menu dot for its
    current reading, if the item is theirs or the household's."""
    try:
        await service.noticed(budget_id, item_id, current_user.id)
    except NotFoundError as e:
        raise _http(e) from e
