"""Wishlist endpoints — thin: parse, authorise, delegate, return.

Reads take the browser's `today`; writes carry it as `client_today`
(`ClientDated`). A picture is uploaded (PUT …/{id}/picture), fetched when an
item is saved with a `picture_url` (the one "Fill from link" found, or one a
person typed), or taken from the item's page by the read straight after a
save (`page_readings.check_now`); either way it is kept by
`services/wishlist_pictures.py`.
"""

import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse

from igab.ai import web
from igab.api.route import CommitRoute
from igab.api.v1.attachments import ALLOWED_CONTENT_TYPES, read_upload
from igab.api.v1.params import parse_form_client_today
from igab.api.v1.schemas.base import ClientDated
from igab.api.v1.schemas.wishlist import (
    AttentionOut,
    BoughtIn,
    EndingPreviewOut,
    LetGoIn,
    LinkedTransactionOut,
    LinkFillIn,
    LinkFillOut,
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
from igab.db.models import Budget
from igab.dependencies import (
    BudgetAccess,
    CurrentUser,
    get_settings_service,
    get_wishlist_service,
)
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.guide.wishlist import WISH_QUANTITY_MAX, WISH_VENDOR_MAX, fill_from_page
from igab.guide.wishlist_service import WishlistService
from igab.services import web_reader
from igab.services.price_checks import READING_OFF, picture_from_link
from igab.services.settings_service import SettingsService
from igab.services.wishlist_pictures import PICTURE_MEDIA_TYPE

#: What a picture may be uploaded as: what a receipt may, less a PDF.
PICTURE_TYPES = ALLOWED_CONTENT_TYPES - {"application/pdf"}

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


@router.post("/{budget_id}/wishlist/link-fill", response_model=LinkFillOut)
async def fill_from_link(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    service: WishlistDep,
    settings: SettingsDep,
    payload: LinkFillIn,
) -> LinkFillOut:
    """What a shop's page offers the add form: the item, the vendor, the
    price and the picture. Reads the page and keeps nothing — no item, no
    reading. Refused, with the reason, while link reading is off or when the
    page cannot be read."""
    url = payload.url.strip()
    reader = await web_reader.reader_of_saved(settings, url)
    if reader is None:
        raise HTTPException(status.HTTP_409_CONFLICT, READING_OFF)
    budget = await service.session.get(Budget, budget_id)
    currency = budget.currency_code if budget is not None else "USD"
    # Nothing is held while the page loads, which can take half a minute.
    await service.session.commit()
    try:
        page = await reader.read(url)
    except web.Refused as e:
        raise HTTPException(status.HTTP_409_CONFLICT, str(e)) from e
    fill = fill_from_page(page, currency)
    return LinkFillOut(url=url, **fill.__dict__)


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
        # Before the picture: nothing is fetched for a list that is off.
        await service.require_enabled(budget_id)
        picture, note = await picture_from_link(service.session, settings, payload.picture_url)
        data = payload.model_dump(exclude={"picture_url"})
        if "owner_user_id" not in payload.model_fields_set:
            del data["owner_user_id"]  # left out: the person adding it
        try:
            made = await service.create(budget_id, data, added_by=current_user.id, picture=picture)
        except InvariantViolation:
            if picture is None:
                raise
            # The page's picture was not one that could be kept; the item is.
            made = await service.create(budget_id, data, added_by=current_user.id)
            note = "That picture could not be read."
        out = WishOut.model_validate(made)
        out.read_link = web.new_link(None, out.url) and await web_reader.reads_links(settings)
        out.picture_note = note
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
        # Before the picture: nothing is fetched for a list that is off.
        await service.require_enabled(budget_id)
        before = (await service.get_item(budget_id, item_id)).url
        picture, note = await picture_from_link(service.session, settings, payload.picture_url)
        data = payload.model_dump(exclude_unset=True, exclude={"picture_url"})
        try:
            saved = await service.update(budget_id, item_id, data, picture=picture)
        except InvariantViolation:
            if picture is None:
                raise
            saved = await service.update(budget_id, item_id, data)
            note = "That picture could not be read."
        out = WishOut.model_validate(saved)
        out.read_link = web.new_link(before, out.url) and await web_reader.reads_links(settings)
        out.picture_note = note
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
    """Some or all of it was bought. Nothing reaches the register; a linked
    transaction is only pointed at. Answers with the bought row — the item
    itself when all were bought, else the purchase split off it."""
    try:
        return WishOut.model_validate(
            await service.bought(
                budget_id,
                item_id,
                on=payload.on,
                paid=payload.paid,
                quantity=payload.quantity,
                transaction_id=payload.transaction_id,
                today=payload.client_today,
            )
        )
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.get(
    "/{budget_id}/wishlist/{item_id}/purchase-candidates",
    response_model=list[LinkedTransactionOut],
)
async def purchase_candidates(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    on: date,
    quantity: Annotated[int | None, Query(ge=1, le=WISH_QUANTITY_MAX)] = None,
    q: Annotated[str | None, Query(max_length=WISH_VENDOR_MAX)] = None,
) -> list[LinkedTransactionOut]:
    """Register spending this purchase might be: the likeliest few around
    `on`, or with `q` the newest whose payee or memo holds it."""
    try:
        rows = await service.purchase_candidates(
            budget_id, item_id, on=on, quantity=quantity, query=q
        )
    except NotFoundError as e:
        raise _http(e) from e
    except InvariantViolation as e:
        # A read with a wrong question, answered like the ending preview's.
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e
    return [LinkedTransactionOut.model_validate(r) for r in rows]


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
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    today: Today = None,
) -> None:
    """The item was opened; clears the opener's own menu dot for its
    current reading, if the item is theirs or the household's and its mark
    is reached now. `today` is the browser's day, which month's envelope
    balance that is judged against."""
    try:
        await service.noticed(budget_id, item_id, current_user.id, today)
    except NotFoundError as e:
        raise _http(e) from e


@router.get("/{budget_id}/wishlist/{item_id}/ending", response_model=EndingPreviewOut)
async def ending_preview(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    outcome: Literal["bought", "let_go"],
    on: date | None = None,
    today: Today = None,
    quantity: Annotated[int | None, Query(ge=1, le=WISH_QUANTITY_MAX)] = None,
) -> EndingPreviewOut:
    """How the item would end if marked bought on `on` (or let go today),
    and the year's figures as they would then read. Nothing is written."""
    try:
        return EndingPreviewOut.model_validate(
            await service.ending_preview(
                budget_id, item_id, outcome=outcome, on=on, today=today, quantity=quantity
            )
        )
    except NotFoundError as e:
        raise _http(e) from e
    except InvariantViolation as e:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(e)) from e


@router.put("/{budget_id}/wishlist/{item_id}/picture", response_model=WishOut)
async def upload_picture(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    file: UploadFile = File(...),
    client_today: str | None = Form(None),
    batch: uuid.UUID | None = Form(None),
) -> WishOut:
    """Give the item a picture, replacing any it had. Kept as a receipt is
    (`utils/images.py`): upright, shrunk, WebP. `batch` — the add's own
    `change_batch` — makes it part of that add's undo."""
    if file.content_type not in PICTURE_TYPES:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"File type {file.content_type} is not a picture"
        )
    content = await read_upload(file)
    try:
        return WishOut.model_validate(
            await service.set_picture(
                budget_id,
                item_id,
                content,
                parse_form_client_today(client_today),
                join_batch=batch,
            )
        )
    except NotFoundError as e:
        raise _http(e) from e
    except InvariantViolation as e:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(e)) from e


@router.delete("/{budget_id}/wishlist/{item_id}/picture", response_model=WishOut)
async def remove_picture(
    budget_id: BudgetAccess,
    item_id: uuid.UUID,
    current_user: CurrentUser,
    service: WishlistDep,
    today: Today = None,
) -> WishOut:
    """Take the item's picture away. ⌘Z puts it back."""
    try:
        return WishOut.model_validate(await service.set_picture(budget_id, item_id, None, today))
    except (InvariantViolation, NotFoundError) as e:
        raise _http(e) from e


@router.get("/{budget_id}/wishlist/{item_id}/picture")
async def picture(
    budget_id: BudgetAccess, item_id: uuid.UUID, current_user: CurrentUser, service: WishlistDep
) -> FileResponse:
    try:
        item = await service.get_item(budget_id, item_id)
    except NotFoundError as e:
        raise _http(e) from e
    path = service.pictures.file(item.picture_path)
    if path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This item has no picture.")
    # The name changes with the picture, so a cached copy is never stale.
    return FileResponse(
        path, media_type=PICTURE_MEDIA_TYPE, headers={"Cache-Control": "private, max-age=86400"}
    )
