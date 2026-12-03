"""What a wish's readings say about its price: the latest one seen, and the
last different one before it — and the rules for a price someone enters by
hand.

Pure: readings in, newest first; a summary out. The readings are the
household's own (`PageSnapshot`): the price a page said each time someone
looked, or a price someone saw and entered — never a history from anyone
else.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any

from igab.domain.exceptions import InvariantViolation

#: `page_snapshots.source` for a price someone entered by hand.
HAND = "hand"

#: Where a hand-entered price was seen ("in store", "a flyer"), at most this
#: long once trimmed. `shared/wish_prices.json` carries the same number to
#: the form, and both test suites check it against this one.
NOTE_MAX = 120


@dataclass(frozen=True)
class Reading:
    id: uuid.UUID
    price: Decimal | None
    currency: str | None
    seen_at: datetime
    #: Whether a picture of the page was kept with it.
    has_screenshot: bool = False
    #: chat | check, or `HAND`.
    source: str = "check"
    #: For a hand-entered price: the day chosen, shown as is.
    seen_on: date | None = None
    #: For a hand-entered price: where it was seen.
    note: str | None = None
    #: Who took the reading or entered the price.
    user_id: uuid.UUID | None = None


def _point(reading: Reading) -> dict[str, Any]:
    return {
        "snapshot_id": reading.id,
        "price": reading.price,
        "currency": reading.currency,
        "seen_at": reading.seen_at,
        "seen_on": reading.seen_on,
        "source": reading.source,
        "note": reading.note,
        "user_id": reading.user_id,
        "has_screenshot": reading.has_screenshot,
    }


def price_trail(readings: list[Reading]) -> dict[str, Any] | None:
    """None until some reading stated a price. Otherwise the latest stated
    price, the most recent earlier one that differed from it (None while it
    has never changed), and how many readings there are in all — a page read
    that found no price still counts as a look."""
    priced = [r for r in readings if r.price is not None]
    if not priced:
        return None
    latest = priced[0]
    earlier = next(
        (r for r in priced[1:] if (r.price, r.currency) != (latest.price, latest.currency)),
        None,
    )
    return {
        **_point(latest),
        "earlier": _point(earlier) if earlier else None,
        "readings": len(readings),
    }


def check_hand_price(price: Decimal, day: date, today: date, note: str | None) -> str | None:
    """A price someone saw, checked: above zero, on a day that has come, with
    a note no longer than `NOTE_MAX` once trimmed. Returns the trimmed note,
    or None for none. The one home for these rules; the form says the same
    before a round trip (`wishDetails.checkHandPrice`)."""
    if price <= 0:
        raise InvariantViolation("A price must be more than zero.")
    if day > today:
        raise InvariantViolation("A price can't be entered for a day that hasn't come yet.")
    trimmed = (note or "").strip() or None
    if trimmed is not None and len(trimmed) > NOTE_MAX:
        raise InvariantViolation(f"Where it was seen can be at most {NOTE_MAX} characters.")
    return trimmed


def hand_sort_at(day: date, today: date, now: datetime, utc_offset_minutes: int) -> datetime:
    """Where a price entered for `day` sorts among a page's readings.

    Ordered by the person's day, and on the same day the later entry wins:

    - entered for today, it sorts as now, after anything read earlier today;
    - entered for an earlier day, it sorts at the end of that day in the
      person's own timezone, so it comes after every page reading of that
      day — it was entered afterwards — and before anything read since.

    The day itself is kept apart (`seen_on`) and shown as is; this instant is
    only an order. Never later than now.
    """
    if day >= today:
        return now
    zone = timezone(timedelta(minutes=utc_offset_minutes))
    end = datetime.combine(day, time(23, 59, 59, 999999), tzinfo=zone).astimezone(UTC)
    return min(end, now)
