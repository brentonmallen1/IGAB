"""What a wish's readings say about its price: the latest one a page stated,
and the last different one before it.

Pure: readings in, newest first; a summary out. The readings are the
household's own (`PageSnapshot`) — the price a page said each time someone
looked, never a history from anyone else.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any


@dataclass(frozen=True)
class Reading:
    id: uuid.UUID
    price: Decimal | None
    currency: str | None
    seen_at: datetime
    #: Whether a picture of the page was kept with it.
    has_screenshot: bool = False


def _point(reading: Reading) -> dict[str, Any]:
    return {
        "snapshot_id": reading.id,
        "price": reading.price,
        "currency": reading.currency,
        "seen_at": reading.seen_at,
        "has_screenshot": reading.has_screenshot,
    }


def price_trail(readings: list[Reading]) -> dict[str, Any] | None:
    """None until some reading stated a price. Otherwise the latest stated
    price, the most recent earlier one that differed from it (None while it
    has never changed), and how many times the page was read in all — a read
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
