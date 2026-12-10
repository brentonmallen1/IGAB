import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import Field, model_validator

from igab.api.v1.schemas.base import ApiModel, ClientDated
from igab.domain.dates import CheckCadence
from igab.guide.wishlist import (
    LET_GO_REASON_MAX,
    MAX_COOLING_DAYS,
    WAIT_REASON_MAX,
    WISH_NAME_MAX,
    WISH_NOTES_MAX,
    WISH_QUANTITY_MAX,
    WISH_TAG_MAX,
    WISH_URL_MAX,
    WISH_VENDOR_MAX,
)

Money = Decimal
Status = Literal["wanted", "bought", "let_go"]
Cadence = CheckCadence
MarkKind = Literal["none", "drop_pct", "at_or_under"]


class _ItemFields(ClientDated):
    """What the add and edit forms both send. `client_today` is the person's
    own date: the day an item is added, which its cool-off counts from."""

    #: Whose it is. Left out on create, it is the person adding it's; null
    #: is the household's.
    owner_user_id: uuid.UUID | None = None
    vendor: str | None = Field(default=None, max_length=WISH_VENDOR_MAX)
    url: str | None = Field(default=None, max_length=WISH_URL_MAX)
    notes: str | None = Field(default=None, max_length=WISH_NOTES_MAX)
    #: Why it is being waited on. See `WishlistItem.wait_reason`.
    wait_reason: str | None = Field(default=None, max_length=WAIT_REASON_MAX)
    #: The envelope it would come out of, read-only. Must be one the budget
    #: assigns into (`IS_ASSIGNABLE`); null for none.
    category_id: uuid.UUID | None = None
    #: The item's tags, as the whole set — replaces what it had.
    tag_ids: list[uuid.UUID] | None = None
    check_cadence: Cadence | None = None
    mark_kind: MarkKind | None = None
    mark_value: Money | None = Field(default=None, ge=0, max_digits=19, decimal_places=4)
    #: A picture to fetch and keep as the item's: the `image_url` "Fill from
    #: link" found, or a picture's address the person gave. Fetched by the
    #: server under the link-reading rules; one that cannot be fetched
    #: leaves the item saved without it, and `picture_note` says why.
    picture_url: str | None = Field(default=None, max_length=WISH_URL_MAX)
    #: Make it its owner's priority (taking over from theirs), or stop, in
    #: the same undo as the rest of the save. Left out, unchanged.
    is_priority: bool | None = None

    @model_validator(mode="after")
    def mark_in_range(self) -> "_ItemFields":
        # "Drops by 100%" is a price of nothing; a percentage past it, or of
        # nothing, is no mark at all.
        if self.mark_kind == "drop_pct" and self.mark_value is not None:
            if not Decimal("0") < self.mark_value < Decimal("100"):
                raise ValueError("A drop is a percentage between 0 and 100")
        return self


class WishCreate(_ItemFields):
    name: str = Field(min_length=1, max_length=WISH_NAME_MAX)
    price: Money = Field(default=Decimal("0"), ge=0, max_digits=19, decimal_places=4)
    #: How many are wanted; `price` is the price of one.
    quantity: int = Field(default=1, ge=1, le=WISH_QUANTITY_MAX)
    #: Left out, the household's usual (the `cooling_days` setting).
    cooling_days: int | None = Field(default=None, ge=0, le=MAX_COOLING_DAYS)


class WishUpdate(_ItemFields):
    name: str | None = Field(default=None, min_length=1, max_length=WISH_NAME_MAX)
    price: Money | None = Field(default=None, ge=0, max_digits=19, decimal_places=4)
    quantity: int | None = Field(default=None, ge=1, le=WISH_QUANTITY_MAX)
    cooling_until: date | None = None
    #: The cool-off as a length: this many days after the item was ADDED,
    #: not after today — so "14" means the same date whenever the edit is
    #: made, and one already behind us simply ends the cool-off. The other
    #: spelling of `cooling_until`; sending both is refused.
    cooling_days: int | None = Field(default=None, ge=0, le=MAX_COOLING_DAYS)

    @model_validator(mode="after")
    def one_cooling_spelling(self) -> "WishUpdate":
        # Presence, not value: `cooling_until: null` (end it) beside a day
        # count is as contradictory as two dates.
        if {"cooling_days", "cooling_until"} <= self.model_fields_set:
            raise ValueError("Set the cooling-off as a date or as days, not both")
        return self


class BoughtIn(ClientDated):
    """`on` is the day it was bought — today, yesterday or another day, never
    before it was added nor after today. `paid` left out is "not said";
    it is what this purchase cost all together. `quantity` left out is all
    still wanted; fewer is a partial purchase (`WishlistService.bought`).
    `transaction_id` points at the register row it was, and only points."""

    on: date
    paid: Money | None = Field(default=None, ge=0, max_digits=19, decimal_places=4)
    quantity: int | None = Field(default=None, ge=1, le=WISH_QUANTITY_MAX)
    transaction_id: uuid.UUID | None = None


class LinkedTransactionOut(ApiModel):
    """A register row a purchase points at, as the purchase shows it."""

    id: uuid.UUID
    account_id: uuid.UUID
    #: The register row's date.
    on: date
    #: As the register stores it: spending is negative.
    amount: Decimal
    payee: str | None
    account: str


class LetGoIn(ClientDated):
    reason: str | None = Field(default=None, max_length=LET_GO_REASON_MAX)


class PriorityIn(ClientDated):
    on: bool


class SimilarIn(ApiModel):
    """What the add form has typed so far."""

    name: str = Field(default="", max_length=WISH_NAME_MAX)
    vendor: str | None = Field(default=None, max_length=WISH_VENDOR_MAX)
    url: str | None = Field(default=None, max_length=WISH_URL_MAX)
    #: The item being edited, which is never "like itself".
    exclude_id: uuid.UUID | None = None


class TagIn(ApiModel):
    name: str = Field(min_length=1, max_length=WISH_TAG_MAX)


class TagMergeIn(ApiModel):
    #: The tag that takes this one's items; this one is then deleted.
    into: uuid.UUID


class PricePoint(ApiModel):
    snapshot_id: uuid.UUID
    price: Decimal
    currency: str | None
    seen_at: datetime
    #: For a price entered by hand: the day chosen. Show this, not `seen_at`,
    #: which only says where it sorts.
    seen_on: date | None
    #: chat | check for a page's reading, hand for a price someone entered.
    source: str
    #: For a price entered by hand: where it was seen.
    note: str | None
    user_id: uuid.UUID | None
    has_screenshot: bool


class PriceSeen(PricePoint):
    """The latest price seen — a page's or one entered by hand — and the
    last different one before it (`domain.price_seen`)."""

    earlier: PricePoint | None
    #: Readings in the item's history, priced or not.
    readings: int


class PageSnapshotOut(ApiModel):
    """One reading of an item's price: what its page said, how it was loaded
    and whether a picture was kept — or, with `source` "hand", a price
    someone entered, who entered it and where they saw it."""

    id: uuid.UUID
    url: str | None
    final_url: str | None
    title: str | None
    price: Decimal | None
    currency: str | None
    via: str | None
    source: str
    has_screenshot: bool
    seen_at: datetime
    #: For a price entered by hand: the day chosen, shown as is.
    seen_on: date | None
    #: Where a hand-entered price was seen; null for a page's reading.
    note: str | None
    #: Who took the reading or entered the price, when known.
    user_name: str | None


class CheckNowIn(ApiModel):
    """What the read straight after a save may also do. Left out, a check
    reads the price and nothing else."""

    #: Keep the product picture the page names, if the item still has none
    #: when the reading comes back: the add or edit form had no picture and
    #: the person did not take one away.
    take_picture: bool = False
    #: The add's own `change_batch`, so the picture joins that add's undo.
    batch: uuid.UUID | None = None


class RemovedPrice(ApiModel):
    """The change a removed hand price made, for the toast's Undo."""

    change_id: uuid.UUID


class HandPriceIn(ClientDated):
    """A price someone saw, entered by hand. Its rules — above zero, a day
    that has come, a short note — are `domain.price_seen.check_hand_price`;
    the bounds here only cap the request's size."""

    price: Decimal = Field(max_digits=19, decimal_places=4)
    seen_on: date
    note: str | None = Field(None, max_length=2000)
    #: Minutes east of UTC in the person's timezone, so a price for an
    #: earlier day sorts at the end of their day (`hand_sort_at`).
    client_utc_offset: int = Field(0, ge=-14 * 60, le=14 * 60)


class EnvelopeOut(ApiModel):
    """The envelope an item would come out of, as the budget page reads it.
    Read-only: the wishlist never writes to it."""

    category_id: uuid.UUID
    name: str
    available: Decimal


class PriorityShareOut(ApiModel):
    """A priority that names the same envelope, and what buying this item
    first would leave toward it (`guide.wishlist.priority_share`)."""

    item_id: uuid.UUID
    name: str
    #: The priority's own price now.
    price: Decimal
    available: Decimal
    left_after: Decimal


class CoolingOut(ApiModel):
    until: date | None
    #: 0 once the cool-off is over.
    days_left: int
    #: Days since it ended; null while it runs or when there was none.
    days_past: int | None


class EndingOut(ApiModel):
    """How a bought or let-go item ended (`guide.wishlist.ending_of`) — what
    its History row says, counted as the figures count it."""

    on: date | None
    #: Days from adding to the ending; null for an old row with no date.
    days: int | None
    #: Days after (+) or before (−) the cool-off ended; null with none.
    vs_cooling: int | None
    waited_out: bool


class MarkOut(ApiModel):
    """Whether an item's price mark is reached (`guide.wishlist.mark_state`):
    the price meets the mark AND the envelope it would come out of holds
    enough. Served for every item, so a client never works it out."""

    reached: bool
    #: When the reading that reached it was taken; null while not reached.
    reached_at: datetime | None
    #: Whether the person asking is someone the item's mark is for — its
    #: owner, or any member for a household item (`mark_is_for`). The card's
    #: "at your mark" shows only when this and `reached` both hold: the
    #: wishlist never points out that someone else's want became affordable.
    for_viewer: bool


class WishOut(ApiModel):
    id: uuid.UUID
    name: str
    vendor: str | None
    #: Whose it is; null is the household's.
    owner_user_id: uuid.UUID | None
    url: str | None
    notes: str | None
    wait_reason: str | None
    #: The price of one the person typed when they added it (or last edited).
    price: Decimal
    #: How many are wanted; on a bought row, how many that purchase took.
    quantity: int
    #: What they all cost now (`guide.wishlist.line_total` of `price_now`):
    #: every total shown or summed is this one, never multiplied client-side.
    total_now: Decimal
    #: On a bought row split off by a partial purchase, the item it came off.
    bought_from_id: uuid.UUID | None
    #: The register row this purchase was, while it is still there.
    transaction_id: uuid.UUID | None
    #: That row as it reads now; null when unlinked or since deleted.
    transaction: LinkedTransactionOut | None
    #: What it costs now (`guide.wishlist.price_now`): the latest price seen,
    #: else `price`. Every current price shown or summed is this one.
    #: Required: a path that forgot it must fail, not show the typed price.
    price_now: Decimal
    status: Status
    #: Required, not optional: a path that forgets to serialize it must
    #: raise, not quietly report an item as not the priority.
    is_priority: bool
    tag_ids: list[uuid.UUID]
    #: The day it was added, as its cool-off in days counts it — served
    #: because the client cannot recover the person's date from
    #: `created_at`, an instant.
    added_on: date
    cooling_until: date | None
    #: The cool-off's length in days, which put back restarts from today.
    cooling_days: int | None
    bought_on: date | None
    paid: Decimal | None
    let_go_on: date | None
    let_go_reason: str | None
    #: Which picture the item has: a token that changes whenever it does,
    #: for a client to cache it by (GET …/{id}/picture). Null with none.
    picture_key: str | None
    check_cadence: Cadence
    #: When the price watch next reads its page, in the server's own day;
    #: null while the cadence is off. Set to tomorrow when a cadence is set,
    #: then a cadence on from each check (`guide.wishlist.next_check_on`).
    next_check_on: date | None
    mark_kind: MarkKind
    mark_value: Decimal | None
    mark_from: Decimal | None
    #: Why the last check — scheduled or Check now — could not read its
    #: page; cleared by the next reading.
    last_check_error: str | None
    created_at: datetime
    #: The six served facts below are required, nullable where they say
    #: so: a path that forgets one must fail at serialization rather than
    #: report a fact as absent.
    #: The envelope it would come out of; null with none, or one since
    #: deleted ("No envelope").
    envelope: EnvelopeOut | None
    priority_share: PriorityShareOut | None
    cooling: CoolingOut
    #: What its page said when read, or a price entered by hand; null until
    #: a reading stated a price.
    price_seen: PriceSeen | None
    #: How it ended; null while it is wanted.
    ending: EndingOut | None
    mark: MarkOut
    #: On a save only: the item has a link it did not have, and link reading
    #: is on, so its page is to be read now (POST …/readings). The server's
    #: decision; the client only carries it out, so it can say what it found.
    read_link: bool = False
    #: On a save that asked for a picture from a link only: why it could not
    #: be fetched. The item is saved all the same.
    picture_note: str | None = None
    #: On an add only: the add's undo batch. A picture chosen in the add form
    #: is sent once the item exists and joins it (`PUT …/picture`, `batch`),
    #: so one undo takes back the add and its picture.
    change_batch: uuid.UUID | None = None


class PriorityOut(ApiModel):
    item: WishOut
    #: The priority this one took over from — the same owner's — if any.
    replaced: WishOut | None


class TagOut(ApiModel):
    id: uuid.UUID
    name: str
    #: Live items carrying it, by status ("2 wanted · 3 bought").
    wanted: int
    bought: int
    let_go: int


class DaysToBuyOut(ApiModel):
    days: int
    item_id: uuid.UUID
    name: str


class WaitingOut(ApiModel):
    """What is still wanted today (`guide.wishlist.waiting_now`), at the
    price now. The same in every window."""

    count: int
    total: Decimal
    cooling: int
    past_cooling: int


class FiguresOut(ApiModel):
    """What the wait did over the window (`guide.wishlist.wishlist_figures`)."""

    range: Literal["year", "all"]
    bought_after_cooling: int
    bought_count: int
    #: What the things bought cost: what was paid, else the price.
    bought_total: Decimal
    shortest: DaysToBuyOut | None
    average_days: int | None
    longest: DaysToBuyOut | None
    not_spent_total: Decimal
    let_go_count: int
    let_go_during_cooling: int
    waiting: WaitingOut


class WishlistSettingsOut(ApiModel):
    cooling_days: int


class WishlistSettingsUpdate(ApiModel):
    cooling_days: int | None = Field(default=None, ge=0, le=MAX_COOLING_DAYS)


class WishlistLimits(ApiModel):
    """The server's limits, served so the forms never spell their own."""

    max_cooling_days: int
    max_name: int
    max_vendor: int
    max_url: int
    max_notes: int
    max_wait_reason: int
    max_let_go_reason: int
    max_tag: int
    #: How long "where it was seen" may be on a price entered by hand.
    max_price_note: int
    #: How many of one thing an item may want.
    max_quantity: int


class WishlistResponse(ApiModel):
    enabled: bool
    #: Every live item, wanted, bought and let go alike.
    items: list[WishOut]
    tags: list[TagOut]
    figures: FiguresOut
    settings: WishlistSettingsOut
    limits: WishlistLimits
    #: Whether pages are read at all (System → AI). Off, a price check
    #: cadence reads nothing, and the item says what to switch on.
    reads_links: bool


class SimilarOut(ApiModel):
    item: WishOut
    #: "link" — the same page; "name" — a close name.
    reason: Literal["link", "name"]


class LinkFillIn(ApiModel):
    url: str = Field(min_length=1, max_length=WISH_URL_MAX)


class LinkFillOut(ApiModel):
    """What a shop's page offers the add form (`guide.wishlist.fill_from_page`).
    Nothing is created or kept by reading it."""

    url: str
    title: str | None
    vendor: str | None
    #: In the budget's currency, or null.
    price: Decimal | None
    currency: str | None
    #: The page gave a price in another currency, which was left out.
    price_left_out: bool
    #: The product's picture, kept when the item is saved with it
    #: (`picture_url`).
    image_url: str | None


class EndingPreviewOut(ApiModel):
    """How an item would end, before it does (`guide.wishlist.ending_preview`)."""

    ending: EndingOut
    figures: FiguresOut
    #: Whether the ending falls in the figures' window.
    in_window: bool
    #: What the `quantity` previewed cost at today's price, of one times how
    #: many (`guide.wishlist.line_total`) — what the Bought dialog offers as
    #: paid.
    price_of_these: Decimal


class AttentionOut(ApiModel):
    """Whether the menu shows a dot beside Wishlist for the viewer."""

    dot: bool
