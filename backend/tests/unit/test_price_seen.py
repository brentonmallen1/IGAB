"""A wish's price trail: the latest price a page stated, and the last
different one before it."""

import uuid
from datetime import UTC, datetime
from decimal import Decimal

from igab.domain.price_seen import Reading, price_trail


def r(day: int, price: str | None, currency: str | None = "USD") -> Reading:
    return Reading(
        uuid.uuid4(),
        Decimal(price) if price is not None else None,
        currency,
        datetime(2026, 12, day, tzinfo=UTC),
    )


class TestPriceTrail:
    def test_nothing_until_a_reading_states_a_price(self):
        assert price_trail([]) is None
        assert price_trail([r(3, None), r(2, None)]) is None

    def test_one_price(self):
        trail = price_trail([r(2, "380.00")])
        assert trail is not None
        assert (trail["price"], trail["earlier"], trail["readings"]) == (Decimal("380.00"), None, 1)

    def test_the_same_price_seen_again_has_nothing_earlier(self):
        trail = price_trail([r(9, "380.00"), r(2, "380.00")])
        assert trail is not None and trail["earlier"] is None

    def test_earlier_is_the_last_different_price_not_the_first(self):
        newest = r(20, "349.00")
        trail = price_trail([newest, r(14, "349.00"), r(10, "399.00"), r(2, "380.00")])
        assert trail is not None
        assert trail["snapshot_id"] == newest.id
        assert trail["earlier"]["price"] == Decimal("399.00")
        assert trail["earlier"]["seen_at"].day == 10

    def test_a_reading_with_no_price_counts_as_a_look_but_not_a_price(self):
        trail = price_trail([r(20, None), r(14, "349.00"), r(2, "380.00")])
        assert trail is not None
        assert (trail["price"], trail["earlier"]["price"], trail["readings"]) == (
            Decimal("349.00"),
            Decimal("380.00"),
            3,
        )

    def test_a_change_of_currency_is_a_change(self):
        trail = price_trail([r(9, "380.00", "CAD"), r(2, "380.00", "USD")])
        assert trail is not None and trail["earlier"]["currency"] == "USD"
