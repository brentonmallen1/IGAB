"""The wishlist's rules, pure.

The wishlist exists to curb impulse spending: something wanted is written
down, waited on, and then bought or let go. It is not part of the budget. An
item may name the envelope it would come out of, read-only, so the list can
say whether it is fundable — and nothing here ever calls attention to an item
because it is affordable.

No I/O: the service gathers rows and balances, this decides what they mean,
and every rule is a one-line test. An envelope's balance is never computed
here; it is the budget page's figure, handed in.
"""

from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

from igab.ai.web import is_web_link
from igab.domain.dates import add_months, month_start, month_starts
from igab.domain.matching import name_similarity
from igab.domain.money import quantize_cents

ZERO = Decimal("0")
HUNDRED = Decimal("100")

DEFAULT_COOLING_DAYS = 30
#: The longest cool-off an item may be given, in days — at creation, on an
#: edit, or as the default for new items. Served, so the form's validation
#: never spells its own 365.
MAX_COOLING_DAYS = 365

#: How long an item's name may be: the column's width, the form's limit and
#: the assistant's, from one number.
WISH_NAME_MAX = 200
#: How long a vendor's name may be.
WISH_VENDOR_MAX = 120
#: How many of one thing an item may want — a bound, not a policy.
WISH_QUANTITY_MAX = 999
#: How long a wishlist tag's name may be.
WISH_TAG_MAX = 60
#: How long a "why I'm waiting" may be. Served like `MAX_COOLING_DAYS`, so
#: the form never spells its own. A sentence or three: it is read back at the
#: moment of temptation, and a page of it would not be.
WAIT_REASON_MAX = 500
#: How long "why I let it go" may be, for the same reason.
LET_GO_REASON_MAX = 500
#: How long an item's link and its notes may be: the form's limit and the
#: assistant's, from one number each.
WISH_URL_MAX = 2000
#: Room for an item's own notes and its old project's, which the rebuild
#: (migration a9e3c5d17f42) joined: 2000 each before, so up to 4002. Under
#: that, every save of a merged item was refused, notes untouched or not.
WISH_NOTES_MAX = 5000

#: Said when something is to be added while the budget's wishlist is off —
#: by the chat's `add_wish` and the MCP's `add_wishlist_item` alike, both
#: before reading anything else they were given.
WISHLIST_OFF = "The wishlist is switched off for this budget. It is turned on in Settings."

Status = Literal["wanted", "bought", "let_go"]
STATUSES: tuple[Status, ...] = ("wanted", "bought", "let_go")
CADENCES = ("off", "daily", "weekly", "monthly")
MARK_KINDS = ("none", "drop_pct", "at_or_under")

#: The report and the figures' two windows.
Range = Literal["year", "all"]
RANGES: tuple[Range, ...] = ("year", "all")

#: How alike two names must be to count as "something like this". WRatio
#: scores a shared word inside a longer name highly, so the bar is high; the
#: same vendor lowers it (`SAME_VENDOR_BONUS`) because "Tent" at the shop you
#: already have a tent from is far more likely the same want.
SIMILAR_NAME_THRESHOLD = 0.86
SAME_VENDOR_BONUS = 0.08
#: How many similar items are offered at most.
SIMILAR_LIMIT = 5


def cooling_days_arg(value: Any) -> int | None:
    """A cool-off length someone named, or None for "the usual".

    Whole days, within `MAX_COOLING_DAYS`; anything else is refused rather
    than clamped, so an item never cools for a period nobody chose.
    """
    if value is None or value == "":
        return None
    try:
        number = float(value)
        whole = not isinstance(value, bool) and number == int(number)
    except (TypeError, ValueError, OverflowError) as exc:
        # OverflowError: an integer too large to be a float, or an infinity.
        raise ValueError("The cooling-off must be a whole number of days.") from exc
    if not whole:
        raise ValueError("The cooling-off must be a whole number of days.")
    if not 0 <= number <= MAX_COOLING_DAYS:
        raise ValueError(f"The cooling-off must be between 0 and {MAX_COOLING_DAYS} days.")
    return int(number)


def added_on(recorded: date | None, created_at: datetime) -> date:
    """The day an item was added — what "14 days" of cool-off counts from.

    `recorded` is the person's own date, stamped at creation from the
    browser's `client_today` (see `utils/clock.recorded_on`). The instant
    `created_at` cannot answer it: every evening west of UTC its date is
    already tomorrow. A row with no recorded date — restored from a snapshot
    that predates the column — falls back to the instant's own date.
    """
    return recorded if recorded is not None else created_at.date()


# ── cool-off ─────────────────────────────────────────────────────────────────


def cooling_until_for(added: date, days: int) -> date:
    """The end of a cool-off `days` long, counted from the day the item was
    added. One rule for both ways of setting it: at creation, where added is
    today, and on an edit, where it may be long past — which can put the end
    in the past too, and that is simply an item no longer cooling off."""
    return added + timedelta(days=max(0, days))


def is_cooling(cooling_until: date | None, today: date) -> bool:
    """Is an item still inside its cool-off on `today`?

    The cool-off is over ON its end date — a purchase that day counts as
    having waited. An item with no cool-off is not cooling.
    """
    return cooling_until is not None and cooling_until > today


def days_past_cooling(cooling_until: date | None, today: date) -> int | None:
    """Days since the cool-off ended, or None while it runs or when there was
    none. 0 on the end date itself: the wait is over, and only just."""
    if cooling_until is None or is_cooling(cooling_until, today):
        return None
    return (today - cooling_until).days


@dataclass(frozen=True)
class Cooling:
    """An item's cool-off as served: when it ends, how many days are left
    (0 once over), and how long ago it ended (None while running)."""

    until: date | None
    days_left: int
    days_past: int | None


def cooling_state(cooling_until: date | None, today: date) -> Cooling:
    left = 0
    if cooling_until is not None and cooling_until > today:
        left = (cooling_until - today).days
    return Cooling(
        until=cooling_until, days_left=left, days_past=days_past_cooling(cooling_until, today)
    )


def cooling_length(added: date, cooling_until: date | None) -> int | None:
    """The cool-off's length in days, as stored on the item (`cooling_days`):
    from the day it was added to its end, never negative; None with none.
    Set whenever the cool-off is set, so put back can reuse it."""
    if cooling_until is None:
        return None
    return max(0, (cooling_until - added).days)


def put_back_cooling(cooling_days: int | None, today: date) -> date | None:
    """The cool-off an item put back on the list starts again with.

    A fresh cool-off of the item's stored length (`cooling_days`), counted
    from today. Put back treats the item as just added: `added_on` moves to
    today with it (the service does that), so its age, its days to buying and
    an edited end all count from the day it came back, and the weeks it sat
    on the Let go list are never counted as waiting. The stored length, never
    one recovered from the dates, so putting back again never grows it.
    A 0-day cool-off puts back as 0 days (ending today: not cooling), and an
    item that never had one gets none.
    """
    if cooling_days is None:
        return None
    return today + timedelta(days=max(0, cooling_days))


def check_bought_on(on: date, added: date, today: date) -> None:
    """Refuse a purchase date the item's own history contradicts: before it
    was added (it was not on the list yet), or after today (it has not
    happened). Raises ValueError with the words to show."""
    if on < added:
        raise ValueError(f"It was added on {added.isoformat()}, so it was bought on or after that.")
    if on > today:
        raise ValueError("That day has not come yet.")


# ── the price now ────────────────────────────────────────────────────────────


def price_now(
    price: Decimal,
    seen_price: Decimal | None,
    seen_currency: str | None,
    budget_currency: str,
) -> Decimal:
    """What an item costs now: the latest price seen — its page's, or one
    entered by hand — else the price on the item, which is what the person
    typed when they added it.

    The one answer every current price reads: a card, a table row, the
    detail's "Price now", the page's total, the report's "still waiting",
    the figures and the chat. A card at the typed $300 beside "At your mark"
    for a $275 reading was the list contradicting itself.

    A reading in another currency is not this budget's money (a page priced
    in euros), so it is not the price now — the same rule `fill_from_page`
    keeps when it fills the form.
    """
    if seen_price is not None and (seen_currency is None or seen_currency == budget_currency):
        return quantize_cents(seen_price)
    return quantize_cents(price)


def line_total(each: Decimal, quantity: int) -> Decimal:
    """What `quantity` of something at `each` come to — the one place an
    item's price is multiplied out. A card's total, the envelope check, the
    figures, the report and the chat all read it from here."""
    return quantize_cents(each * max(1, quantity))


# ── priorities sharing an envelope ───────────────────────────────────────────


@dataclass(frozen=True)
class ShareInput:
    """One item, as `priority_share` reads it. `price` is what they all cost
    now (`line_total` of the price now): buying it first takes all of them
    out of the envelope."""

    id: UUID
    name: str
    status: str
    is_priority: bool
    category_id: UUID | None
    price: Decimal
    owner_user_id: UUID | None
    added_on: date


@dataclass(frozen=True)
class PriorityShare:
    """A priority this item shares an envelope with, and what buying this one
    first would leave toward it: "Hobbies holds $420 … would leave $301
    toward it"."""

    item_id: UUID
    name: str
    #: The priority's own price now (`price_now`): "of the tent's $389".
    price: Decimal
    #: What the envelope holds now — the budget page's figure.
    available: Decimal
    #: What it would hold after buying this item first.
    left_after: Decimal


def priority_share(
    item: ShareInput, items: Iterable[ShareInput], available: Decimal | None
) -> PriorityShare | None:
    """The owner-priority, still wanted, that names the same envelope as
    `item`, with what buying `item` first would leave toward it.

    None when `item` is not wanted, names no envelope (or one with no
    balance to read), or is itself the priority; or when no priority names
    its envelope. Several owners may each have a priority on one envelope:
    the item's own owner's comes first, then the household's, then the
    earliest added — one answer, so a card and the chat say the same thing.
    """
    if item.status != "wanted" or item.category_id is None or available is None:
        return None
    if item.is_priority:
        return None
    sharing = [
        other
        for other in items
        if other.id != item.id
        and other.is_priority
        and other.status == "wanted"
        and other.category_id == item.category_id
    ]
    if not sharing:
        return None

    def order(other: ShareInput) -> tuple[int, date, str]:
        if other.owner_user_id == item.owner_user_id:
            rank = 0
        elif other.owner_user_id is None:
            rank = 1
        else:
            rank = 2
        return (rank, other.added_on, str(other.id))

    chosen = min(sharing, key=order)
    held = quantize_cents(available)
    return PriorityShare(
        item_id=chosen.id,
        name=chosen.name,
        price=quantize_cents(chosen.price),
        available=held,
        left_after=held - quantize_cents(item.price),
    )


# ── the price watch's schedule ───────────────────────────────────────────────


def keep_one_pin_per_owner(
    rows: Sequence[dict[str, Any]], owner_of: Callable[[dict[str, Any]], Any]
) -> None:
    """Clear, in place, every pin past each owner's first among items still
    wanted, by the old queue order (`priority`, where a row still has it,
    then when made) — `uq_wishlist_priority_per_owner` as rows about to be
    inserted must meet it.

    `owner_of` says whose a row will be once inserted. A snapshot's owners
    are mapped to the target budget's members first, and someone who is not
    one becomes the household: two people's pins can meet there, so the
    check must use the owner the row will have, not the one in the file.
    """
    queue = sorted(
        (
            r
            for r in rows
            if r.get("is_priority") and r.get("status") == "wanted" and not r.get("is_deleted")
        ),
        key=lambda r: (r.get("priority") or 0, str(r.get("created_at")), str(r["id"])),
    )
    pinned: set[str] = set()
    for row in queue:
        owner = str(owner_of(row))
        if owner in pinned:
            row["is_priority"] = False
        pinned.add(owner)


def next_check_on(cadence: str, checked_on: date) -> date | None:
    """When an item checked on `checked_on` is next due: a day, a week, or
    the same day next month — clamped, so a check on Jan 31 is next due on
    Feb 28 (`domain.dates.add_months`). Counted from the day the check ran,
    not from the day it was due: a server that was down for a week checks
    once when it comes back, then keeps the cadence from there. None while
    the cadence is off."""
    if cadence == "daily":
        return checked_on + timedelta(days=1)
    if cadence == "weekly":
        return checked_on + timedelta(days=7)
    if cadence == "monthly":
        return add_months(checked_on, 1)
    return None


def first_check_on(cadence: str, today: date) -> date | None:
    """When an item whose cadence was just set (or changed) is first due:
    tomorrow, whatever the cadence. Never today: saving the form must not
    send a request to a shop as a side effect, and "Check now" is there for
    a reading this minute. A new link is read at once anyway (`read_link`).
    None while the cadence is off."""
    if cadence not in ("daily", "weekly", "monthly"):
        return None
    return today + timedelta(days=1)


# ── price marks and the menu dot ─────────────────────────────────────────────


def mark_reached(
    *,
    kind: str,
    value: Decimal | None,
    mark_from: Decimal | None,
    price: Decimal | None,
    available: Decimal | None,
    quantity: int = 1,
) -> bool:
    """Has an item's price mark been reached?

    Both must hold. The price meets the mark — down `value` percent from
    `mark_from` (the price when the mark was set), or at or under `value` —
    AND the envelope it would come out of holds at least that price. A mark
    needs an envelope: without one the price is still read and shown, but
    nothing is ever called out. `price` is the latest price seen of one;
    with none there is nothing to have reached. The mark is on the price of
    one, and the envelope must hold all `quantity` of them.
    """
    if price is None or available is None or value is None:
        return False
    if kind == "at_or_under":
        meets = price <= value
    elif kind == "drop_pct":
        if mark_from is None or mark_from <= ZERO:
            return False
        meets = price <= mark_from * (HUNDRED - value) / HUNDRED
    else:
        return False
    return meets and available >= line_total(price, quantity)


@dataclass(frozen=True)
class MarkState:
    """Whether an item's mark is reached, and since when."""

    reached: bool
    #: When the reading that reached it was taken: the first of the latest
    #: unbroken run of readings at the mark. None while not reached.
    reached_at: datetime | None


NOT_REACHED = MarkState(reached=False, reached_at=None)


def mark_state(
    *,
    status: str,
    kind: str,
    value: Decimal | None,
    mark_from: Decimal | None,
    readings: Iterable[tuple[datetime, Decimal | None]],
    available: Decimal | None,
    quantity: int = 1,
) -> MarkState:
    """Is an item's mark reached, and by which reading?

    `readings` are the item's (seen_at, price) newest first — a page's
    readings and prices entered by hand alike. The latest priced one decides
    whether the mark is reached (`mark_reached`). It was reached by the
    oldest reading of the unbroken run, back from the latest, that each
    reach it: a daily check that finds the same low price again is the same
    news, not new news, so the dot does not come back for it once the item
    has been opened. A reading that stated no price neither breaks the run
    nor joins it. Only an item still wanted has a mark to reach.
    """
    if status != "wanted":
        return NOT_REACHED
    since: datetime | None = None
    for seen_at, price in readings:
        if price is None:
            continue
        if not mark_reached(
            kind=kind,
            value=value,
            mark_from=mark_from,
            price=price,
            available=available,
            quantity=quantity,
        ):
            break
        since = seen_at
    return MarkState(reached=since is not None, reached_at=since)


def mark_is_for(viewer: UUID | None, owner_user_id: UUID | None) -> bool:
    """Is an item's mark any of `viewer`'s business? Its owner's, and every
    member's for a household item (no owner). The one ownership rule behind
    the dot and the card's "at your mark": the wishlist never tells anyone
    that someone else's want has become affordable."""
    if viewer is None:
        return False
    return owner_user_id is None or owner_user_id == viewer


@dataclass(frozen=True)
class DotInput:
    """One item, as the menu dot reads it."""

    status: str
    owner_user_id: UUID | None
    #: `mark_state(…).reached` for the item.
    reached: bool
    #: When the reading that reached the mark was taken (`mark_state`).
    reached_at: datetime | None
    #: When THIS viewer last opened the item (`wishlist_mark_seen`); None if
    #: they never have. Each person's own, so one member opening a household
    #: item leaves everyone else's dot alone.
    seen_at: datetime | None


def dot_visible_to(viewer: UUID, items: Iterable[DotInput]) -> bool:
    """Does the menu show a dot beside Wishlist for `viewer`?

    For any item still wanted whose mark is reached, that is the viewer's
    (`mark_is_for`) — a household item is every member's — and that they
    have not opened since the reading that reached it. Opening the item
    stamps the viewer's own `seen_at`, which is what clears their dot.
    """
    for item in items:
        if item.status != "wanted" or not item.reached:
            continue
        if not mark_is_for(viewer, item.owner_user_id):
            continue
        if item.seen_at is None:
            return True
        if item.reached_at is not None and item.seen_at < item.reached_at:
            return True
    return False


# ── similar items ────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class SimilarInput:
    id: UUID
    name: str
    vendor: str | None
    #: The item's link as `ai.web.link_key` reads it; None with no link.
    link_key: str | None
    status: str


@dataclass(frozen=True)
class SimilarMatch:
    id: UUID
    #: "link" — the same page; "name" — a close name.
    reason: Literal["link", "name"]
    score: float


def _same_vendor(a: str | None, b: str | None) -> bool:
    return bool(a and b and a.strip().casefold() == b.strip().casefold())


def similar_items(
    *,
    name: str,
    vendor: str | None,
    link_key: str | None,
    items: Iterable[SimilarInput],
    exclude: UUID | None = None,
) -> list[SimilarMatch]:
    """Items still wanted that look like this one — "you already have
    something like this".

    The same normalised link is a match whatever the names say. Otherwise a
    close name (`domain.matching.name_similarity`, the one similarity in the
    app), with the same vendor counting in its favour. Bought and let-go
    items are not compared: the question is whether it is already on the
    list. Best first, at most `SIMILAR_LIMIT`.
    """
    out: list[SimilarMatch] = []
    for item in items:
        if item.status != "wanted" or item.id == exclude:
            continue
        if link_key is not None and item.link_key == link_key:
            out.append(SimilarMatch(item.id, "link", 1.0))
            continue
        score = name_similarity(name.strip(), item.name.strip(), unknown=0.0)
        if _same_vendor(vendor, item.vendor):
            score += SAME_VENDOR_BONUS
        if score >= SIMILAR_NAME_THRESHOLD:
            out.append(SimilarMatch(item.id, "name", min(score, 1.0)))
    out.sort(key=lambda m: (m.reason != "link", -m.score, str(m.id)))
    return out[:SIMILAR_LIMIT]


def from_same_vendor(vendor: str | None, items: Iterable[SimilarInput]) -> list[UUID]:
    """Items still wanted from this vendor, by the vendor test `similar_items`
    favours a name with: "you already have two Trailhead things". Not a
    likeness — a stove is not a tent — so the add form's duplicate check
    never uses it; the chat names them beside the similar ones. Oldest
    first, as `items` arrive."""
    if not vendor or not vendor.strip():
        return []
    return [i.id for i in items if i.status == "wanted" and _same_vendor(vendor, i.vendor)]


# ── an item asked for in words ───────────────────────────────────────────────


def words_error(
    *,
    name: str,
    vendor: str | None = None,
    wait_reason: str | None = None,
    url: str | None = None,
    notes: str | None = None,
) -> str | None:
    """Why an item asked for in words — by the chat or an MCP caller, which
    the form's schema never sees — cannot be added as given, or None.
    Refused, like the form refuses them, never cut to fit: a reason that
    stops mid-sentence is not the reason the person gave."""
    if not name.strip():
        return "Name the thing to add to the wishlist."
    if len(name) > WISH_NAME_MAX:
        return "That name is too long. Shorten it."
    if vendor and len(vendor) > WISH_VENDOR_MAX:
        return f"Keep the vendor under {WISH_VENDOR_MAX} characters."
    if wait_reason and len(wait_reason) > WAIT_REASON_MAX:
        return f"Keep the reason under {WAIT_REASON_MAX} characters."
    problem = link_error(url)
    if problem:
        return problem
    if notes and len(notes) > WISH_NOTES_MAX:
        return f"Keep the description under {WISH_NOTES_MAX} characters."
    return None


def link_error(url: str | None) -> str | None:
    """Why a wish cannot keep this link, or None. Blank is no link, which
    is allowed. Otherwise a web address (`ai.web.is_web_link`) no longer
    than `WISH_URL_MAX`: the list opens it and the price watch reads it, so
    a `javascript:` or `ftp:` link is refused on every path that sets one —
    the form, the chat and the MCP."""
    if not url or not url.strip():
        return None
    if len(url) > WISH_URL_MAX:
        return f"Keep the link under {WISH_URL_MAX} characters."
    if not is_web_link(url):
        return "A link must be a web address, starting http:// or https://."
    return None


@dataclass(frozen=True)
class SaidWish:
    """An item asked for in words, not through the form: by the chat's
    `add_wish` once confirmed, or the MCP's `add_wishlist_item`. Tags are
    names, as a person or a model says them. Built from a tool's arguments
    by `ai.actions.said_wish`, the one reading both tools share."""

    name: str
    price: Decimal
    vendor: str | None = None
    tags: tuple[str, ...] = ()
    cooling_days: int | None = None
    wait_reason: str | None = None
    url: str | None = None
    notes: str | None = None


# ── tags named in words ──────────────────────────────────────────────────────


@dataclass(frozen=True)
class NamedTags:
    """Tags asked for by name, as the household's list reads them."""

    #: The matched tags' ids, in the order asked, each once.
    ids: list[UUID]
    #: Their names as the list spells them ("Outdoors", asked as "outdoors").
    names: list[str]
    #: Names asked for that are not on the list, as asked. Ignored, never
    #: made: a tag is the household's vocabulary, and a chat or an MCP
    #: caller inventing one would grow it behind their back.
    unknown: list[str]


def tags_named(asked: Iterable[Any], tags: Iterable[tuple[UUID, str]]) -> NamedTags:
    """Match tag names, given in words by the chat or an MCP caller, to the
    household's tags: trimmed, case ignored. Blank and repeated names are
    dropped."""
    by_key = {name.strip().casefold(): (tag_id, name) for tag_id, name in tags}
    ids: list[UUID] = []
    names: list[str] = []
    unknown: list[str] = []
    seen: set[str] = set()
    for raw in asked:
        word = " ".join(str(raw or "").split())
        key = word.casefold()
        if not word or key in seen:
            continue
        seen.add(key)
        if key in by_key:
            tag_id, name = by_key[key]
            ids.append(tag_id)
            names.append(name)
        else:
            unknown.append(word)
    return NamedTags(ids=ids, names=names, unknown=unknown)


# ── figures and the report ───────────────────────────────────────────────────


@dataclass(frozen=True)
class FigureInput:
    """One item, as the figures and the report read it. `price` is what they
    all cost now (`line_total` of `price_now`): what it costs while wanted,
    and what it would have cost once let go — the price last seen before
    the watch stopped. A bought row's is what that purchase took."""

    id: UUID
    name: str
    status: str
    price: Decimal
    paid: Decimal | None
    owner_user_id: UUID | None
    added_on: date
    cooling_until: date | None
    bought_on: date | None
    let_go_on: date | None
    let_go_reason: str | None


def range_start(window: Range, today: date) -> date | None:
    """The first day `window` covers, or None for all time. "year" is the
    calendar year of the reader's `today` — Jan 1 to today, what "this year"
    says. Early in January it is nearly empty, which is the truth; "all" is
    the other choice."""
    if window == "all":
        return None
    return date(today.year, 1, 1)


def ended_on(item: FigureInput) -> date | None:
    if item.status == "bought":
        return item.bought_on
    if item.status == "let_go":
        return item.let_go_on
    return None


def _in_range(item: FigureInput, start: date | None, today: date) -> bool:
    """An ended item counts in the window its ending falls in. An ending
    with no date (an old row) counts in "all" only."""
    ended = ended_on(item)
    if ended is None:
        return start is None and item.status != "wanted"
    return (start is None or ended >= start) and ended <= today


def waited_out(item: FigureInput) -> bool:
    """Did this ending come after the cool-off? An item that never had one
    had nothing to cut short, and counts as having waited."""
    ended = ended_on(item)
    if item.cooling_until is None or ended is None:
        return True
    return ended >= item.cooling_until


@dataclass(frozen=True)
class Ending:
    """How an item that was bought or let go ended, as served on the item.

    The History tables say this per row ("44 days · 14 past", "let go after
    12 days") and the figures count it, so both read it from here: a row
    that said 14 past beside a figure that counted it as rushed would be the
    list contradicting itself.
    """

    on: date | None
    #: Days from adding to the ending; None for an old row with no date.
    days: int | None
    #: Days after (+) or before (−) the cool-off ended; 0 on its last day.
    #: None with no cool-off, or no date.
    vs_cooling: int | None
    #: Whether it ended only once the cool-off was over (`waited_out`).
    waited_out: bool


def ending_of(item: FigureInput) -> Ending | None:
    """The ending of an item that was bought or let go; None while wanted."""
    if item.status not in ("bought", "let_go"):
        return None
    ended = ended_on(item)
    return Ending(
        on=ended,
        days=None if ended is None else (ended - item.added_on).days,
        vs_cooling=(
            None
            if ended is None or item.cooling_until is None
            else (ended - item.cooling_until).days
        ),
        waited_out=waited_out(item),
    )


@dataclass(frozen=True)
class DaysToBuy:
    days: int
    item_id: UUID
    name: str


@dataclass(frozen=True)
class Waiting:
    """What is still wanted today: how many things, what they cost at the
    price now, and how many are still cooling off and past it. No window —
    a want that has not ended belongs to none, so "this year" and "all
    time" say the same here."""

    count: int
    total: Decimal
    cooling: int
    #: Wanted with a cool-off that is over, its last day included
    #: (`days_past_cooling`). An item that never had one is neither.
    past_cooling: int


def waiting_now(items: Iterable[FigureInput], today: date) -> Waiting:
    wanted = [i for i in items if i.status == "wanted"]
    return Waiting(
        count=len(wanted),
        total=quantize_cents(sum((i.price for i in wanted), ZERO)),
        cooling=sum(1 for i in wanted if is_cooling(i.cooling_until, today)),
        past_cooling=sum(
            1 for i in wanted if days_past_cooling(i.cooling_until, today) is not None
        ),
    )


def spent_on(item: FigureInput) -> Decimal:
    """What a bought item cost: what was paid when they said, else its
    price. "Paid" left blank is not said, never zero."""
    return item.paid if item.paid is not None else item.price


@dataclass(frozen=True)
class Figures:
    """What the wait did, over a window."""

    #: Bought after the cool-off, out of how many bought.
    bought_after_cooling: int
    bought_count: int
    #: What the things bought cost (`spent_on`): "$981 spent on 8 things".
    bought_total: Decimal
    #: Days from adding to buying: shortest, average, longest. None with
    #: nothing bought — an average of no days is not zero days.
    shortest: DaysToBuy | None
    average_days: int | None
    longest: DaysToBuy | None
    #: Let go: what it would have cost, and how many.
    not_spent_total: Decimal
    let_go_count: int
    #: Let go while still cooling off.
    let_go_during_cooling: int
    #: What is still wanted, today (`waiting_now`).
    waiting: Waiting


def _ended_in(items: Iterable[FigureInput], window: Range, today: date) -> list[FigureInput]:
    start = range_start(window, today)
    return [i for i in items if _in_range(i, start, today)]


def wishlist_figures(items: Iterable[FigureInput], window: Range, today: date) -> Figures:
    """The figures the wishlist page leads with, for the reader's `today`.

    An item counts in the window its ending falls in. Days to buy run from
    the day it was added to the day it was bought; an item bought with no
    recorded day is counted as bought but has no days to give.
    """
    items = list(items)
    ended = _ended_in(items, window, today)
    bought = [i for i in ended if i.status == "bought"]
    let_go = [i for i in ended if i.status == "let_go"]

    # The same days each row's `ending` serves, so a figure and the History
    # table can never count one item two ways.
    endings = [(i, ending_of(i)) for i in bought]
    timed = [
        DaysToBuy(e.days, i.id, i.name) for i, e in endings if e is not None and e.days is not None
    ]
    by_days = sorted(timed, key=lambda d: (d.days, d.name, str(d.item_id)))
    return Figures(
        bought_after_cooling=sum(1 for i in bought if waited_out(i)),
        bought_count=len(bought),
        bought_total=quantize_cents(sum((spent_on(i) for i in bought), ZERO)),
        shortest=by_days[0] if by_days else None,
        average_days=round(sum(d.days for d in timed) / len(timed)) if timed else None,
        longest=by_days[-1] if by_days else None,
        not_spent_total=quantize_cents(sum((i.price for i in let_go), ZERO)),
        let_go_count=len(let_go),
        let_go_during_cooling=sum(1 for i in let_go if not waited_out(i)),
        waiting=waiting_now(items, today),
    )


Ended = Literal["bought", "let_go"]


@dataclass(frozen=True)
class EndingPreview:
    """How an item WOULD end, before it does: what the Bought and Let go
    dialogs say while the person is still choosing the day."""

    ending: Ending
    #: The figures as they would read with this item ended so.
    figures: Figures
    #: Whether this ending falls in the figures' window — a purchase dated
    #: last year changes no "this year" figure, and the dialog must not say
    #: it does.
    in_window: bool


def ending_preview(
    item: FigureInput,
    items: Iterable[FigureInput],
    *,
    outcome: Ended,
    on: date,
    window: Range,
    today: date,
) -> EndingPreview:
    """`item`, ended as `outcome` on `on`, and the figures over `items` with
    it so. The same `ending_of` and `wishlist_figures` the item and the page
    are served from, so the dialog's "8 of 9" is the figure the page shows
    once the item is marked. A bought day is checked as marking it would
    (`check_bought_on`, which raises ValueError with the words to show)."""
    if item.status != "wanted":
        raise ValueError("Only an item still wanted can end.")
    if outcome == "bought":
        check_bought_on(on, item.added_on, today)
        ended = replace(item, status="bought", bought_on=on)
    else:
        ended = replace(item, status="let_go", let_go_on=on)
    after = [ended if i.id == item.id else i for i in items]
    ending = ending_of(ended)
    if ending is None:  # never: it has just ended
        raise ValueError("Only an item that ended has an ending.")
    return EndingPreview(
        ending=ending,
        figures=wishlist_figures(after, window, today),
        in_window=_in_range(ended, range_start(window, today), today),
    )


# ── filling the form from a link ─────────────────────────────────────────────


@dataclass(frozen=True)
class LinkFill:
    """What a shop's page offers the add form (`fill_from_page`)."""

    title: str | None
    vendor: str | None
    #: In the budget's currency, or None — see `fill_from_page`.
    price: Decimal | None
    #: The currency the page stated, when it stated one.
    currency: str | None
    #: True when the page gave a price in another currency, which was left
    #: out rather than filled in as if it were the budget's money.
    price_left_out: bool
    image_url: str | None


def _site_of(url: str) -> str | None:
    """A page's host as a vendor's name, when the page names no site: the
    host without its "www.". Better than nothing; the person can edit it."""
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return None
    host = host.removeprefix("www.")
    return host or None


def fill_from_page(page: dict[str, Any], budget_currency: str) -> LinkFill:
    """The add form's fields from what a page says (`ai.web.read_page`).

    The item is the product's name, the vendor the site's own name (else its
    host), the picture the product's. A price is filled in only in the
    budget's currency, or when the page states none: $449 read off a page
    priced in euros would be filled in as dollars, and the wishlist is not
    where a price is converted.
    """
    raw = page.get("price")
    currency = page.get("currency")
    price: Decimal | None = None
    left_out = False
    if raw is not None:
        if currency is None or currency == budget_currency:
            price = quantize_cents(Decimal(str(raw)))
        else:
            left_out = True
    title = page.get("title")
    vendor = page.get("site") or _site_of(str(page.get("url") or ""))
    return LinkFill(
        title=title[:WISH_NAME_MAX] if title else None,
        vendor=vendor[:WISH_VENDOR_MAX] if vendor else None,
        price=price,
        currency=currency,
        price_left_out=left_out,
        image_url=page.get("image"),
    )


#: How an item ended (or has not yet): the report's "how each one ended".
Outcome = Literal[
    "bought_after_cooling",
    "bought_during_cooling",
    "let_go_after_cooling",
    "let_go_during_cooling",
    "still_cooling",
    "still_wanted",
]
OUTCOMES: tuple[Outcome, ...] = (
    "bought_after_cooling",
    "bought_during_cooling",
    "let_go_after_cooling",
    "let_go_during_cooling",
    "still_cooling",
    "still_wanted",
)


def outcome_of(item: FigureInput, today: date) -> Outcome:
    if item.status == "bought":
        return "bought_after_cooling" if waited_out(item) else "bought_during_cooling"
    if item.status == "let_go":
        return "let_go_after_cooling" if waited_out(item) else "let_go_during_cooling"
    return "still_cooling" if is_cooling(item.cooling_until, today) else "still_wanted"


@dataclass(frozen=True)
class LetGoInMonth:
    name: str
    price: Decimal


@dataclass(frozen=True)
class MonthPoint:
    month: date
    #: Not spent in this month alone, and everything up to and including it.
    amount: Decimal
    cumulative: Decimal
    #: What was let go that month, in the order it was let go: what the
    #: chart's tooltip names under the month's total.
    let_go: list[LetGoInMonth] = field(default_factory=list)


@dataclass(frozen=True)
class LetGoRow:
    item_id: UUID
    name: str
    price: Decimal
    let_go_on: date | None
    reason: str | None
    owner_user_id: UUID | None
    #: Let go only once the cool-off was over (`waited_out`), or during it.
    waited_out: bool


@dataclass(frozen=True)
class WhoseRow:
    owner_user_id: UUID | None
    total: Decimal
    count: int


@dataclass(frozen=True)
class Series:
    cumulative: list[MonthPoint]
    let_go: list[LetGoRow]
    by_whose: list[WhoseRow]
    #: Every outcome, zeros included, in `OUTCOMES` order.
    outcomes: list[tuple[Outcome, int]] = field(default_factory=list)


def report_series(items: Sequence[FigureInput], window: Range, today: date) -> Series:
    """The Wishlist report's series, for the reader's `today`.

    - cumulative not spent, a point per month across the window (for "all",
      from the first month anything was let go);
    - the let-go list with reasons, newest first;
    - not spent by whose, largest first;
    - how each one ended: the ended items in the window, plus every item
      still wanted (which has not ended, so belongs to no window).
    """
    start = range_start(window, today)
    ended = _ended_in(items, window, today)
    let_go = [i for i in ended if i.status == "let_go"]

    dated = sorted(
        ((i.let_go_on, i) for i in let_go if i.let_go_on is not None),
        key=lambda d: (d[0], d[1].name, str(d[1].id)),
    )
    first = start if start is not None else min((day for day, _ in dated), default=None)
    cumulative: list[MonthPoint] = []
    if first is not None:
        per_month: dict[date, list[FigureInput]] = {}
        for day, i in dated:
            per_month.setdefault(month_start(day), []).append(i)
        running = ZERO
        for month in month_starts(first, today):
            here = per_month.get(month, [])
            amount = quantize_cents(sum((i.price for i in here), ZERO))
            running += amount
            cumulative.append(
                MonthPoint(
                    month,
                    amount,
                    running,
                    [LetGoInMonth(i.name, quantize_cents(i.price)) for i in here],
                )
            )

    rows = sorted(
        (
            LetGoRow(
                i.id,
                i.name,
                quantize_cents(i.price),
                i.let_go_on,
                i.let_go_reason,
                i.owner_user_id,
                waited_out(i),
            )
            for i in let_go
        ),
        key=lambda r: (r.let_go_on or date.min, r.name),
        reverse=True,
    )

    whose: dict[UUID | None, list[Decimal]] = {}
    for i in let_go:
        whose.setdefault(i.owner_user_id, []).append(i.price)
    by_whose = sorted(
        (WhoseRow(owner, quantize_cents(sum(p, ZERO)), len(p)) for owner, p in whose.items()),
        key=lambda r: (-r.total, str(r.owner_user_id)),
    )

    counted = ended + [i for i in items if i.status == "wanted"]
    tally = Counter(outcome_of(i, today) for i in counted)
    return Series(
        cumulative=cumulative,
        let_go=rows,
        by_whose=by_whose,
        outcomes=[(o, tally.get(o, 0)) for o in OUTCOMES],
    )


# ── linking a purchase to the register ───────────────────────────────────────

#: How far either side of the purchase date a transaction is suggested from.
CANDIDATE_WINDOW_DAYS = 7
#: How many suggestions the dialog lists.
CANDIDATE_LIMIT = 5


@dataclass(frozen=True)
class CandidateInput:
    """A register outflow, as `rank_purchase_candidates` reads it. `amount`
    is the spending as a positive figure."""

    id: UUID
    on: date
    amount: Decimal
    payee: str | None


def rank_purchase_candidates(
    rows: Iterable[CandidateInput],
    *,
    on: date,
    expected: Decimal,
    vendor: str | None,
    limit: int = CANDIDATE_LIMIT,
) -> list[UUID]:
    """The register spending most likely to be this purchase, best first.

    Only rows within `CANDIDATE_WINDOW_DAYS` of `on`. Each is scored half on
    how close its amount is to `expected` (the price × how many) and half on
    how much its payee reads like the item's `vendor` (`name_similarity`; a
    missing name on either side counts as an even chance, so a purchase with
    no vendor is ranked on the amount alone). Ties go to the nearer date.
    Suggestions only: the person picks, and nothing is linked unasked.
    """
    window = timedelta(days=CANDIDATE_WINDOW_DAYS)
    near = [r for r in rows if abs(r.on - on) <= window]

    def score(row: CandidateInput) -> tuple[float, int, str]:
        base = max(expected, Decimal("1"))
        miss = float(min(abs(row.amount - expected) / base, Decimal("1")))
        named = name_similarity(row.payee, vendor, unknown=0.5)
        return (-(0.5 * (1 - miss) + 0.5 * named), abs((row.on - on).days), str(row.id))

    return [r.id for r in sorted(near, key=score)[:limit]]


def check_wanted_quantity(quantity: int | None) -> int:
    """How many an item wants: one when not said, else between one and
    `WISH_QUANTITY_MAX`. The schema's `Field(ge=1, le=...)` reads the same
    constant; this is the service's word for MCP and chat."""
    if quantity is None:
        return 1
    if quantity < 1:
        raise ValueError("At least one must be wanted")
    if quantity > WISH_QUANTITY_MAX:
        raise ValueError(f"At most {WISH_QUANTITY_MAX} can be wanted")
    return quantity


def check_bought_quantity(quantity: int | None, wanted: int) -> int:
    """How many a purchase takes: all still wanted when not said, else
    between one and that many. Refuses (ValueError) rather than clamping —
    buying 3 of 2 is a mistake to show, not to quietly correct."""
    if quantity is None:
        return wanted
    if quantity < 1:
        raise ValueError("A purchase takes at least one")
    if quantity > wanted:
        raise ValueError(f"Only {wanted} {'is' if wanted == 1 else 'are'} still wanted")
    return quantity
