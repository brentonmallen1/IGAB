"""The rules for a price entered by hand (`domain.price_seen`), how the chat
words where a price came from, and the one limit the form shares."""

import json
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from igab.ai.tools.wish_handlers import _price_point
from igab.domain.exceptions import InvariantViolation
from igab.domain.price_seen import HAND, NOTE_MAX, check_hand_price, hand_sort_at
from igab.utils.clock import client_day, today_utc

TODAY = date(2026, 12, 3)
NOW = datetime(2026, 12, 3, 18, 30, tzinfo=UTC)


def test_the_form_reads_the_same_note_limit():
    shared = json.loads(
        (Path(__file__).resolve().parents[3] / "shared" / "wish_prices.json").read_text()
    )
    assert shared["note_max"] == NOTE_MAX


class TestCheck:
    def test_a_note_is_trimmed_then_measured(self):
        note = check_hand_price(Decimal("5"), TODAY, TODAY, "  " + "x" * NOTE_MAX + " ")
        assert note == "x" * NOTE_MAX
        assert check_hand_price(Decimal("5"), TODAY, TODAY, "   ") is None
        with pytest.raises(InvariantViolation, match=str(NOTE_MAX)):
            check_hand_price(Decimal("5"), TODAY, TODAY, "x" * (NOTE_MAX + 1))

    @pytest.mark.parametrize("price", [Decimal("0"), Decimal("-1")])
    def test_a_price_above_zero(self, price):
        with pytest.raises(InvariantViolation):
            check_hand_price(price, TODAY, TODAY, None)

    def test_not_a_day_still_to_come(self):
        with pytest.raises(InvariantViolation):
            check_hand_price(Decimal("5"), date(2026, 12, 4), TODAY, None)


class TestSortAt:
    def test_today_sorts_as_now(self):
        assert hand_sort_at(TODAY, TODAY, NOW, -8 * 60) == NOW

    def test_an_earlier_day_sorts_at_the_end_of_that_day_where_they_are(self):
        at = hand_sort_at(date(2026, 12, 1), TODAY, NOW, -8 * 60)
        # 23:59:59.999999 Pacific on Dec 1 is 07:59:59.999999 UTC on Dec 2.
        assert at == datetime(2026, 12, 2, 7, 59, 59, 999999, tzinfo=UTC)

    def test_never_after_now(self):
        """Yesterday's end, east of UTC, can still lie ahead in UTC terms
        only if 'today' were wrong; it is capped at now all the same."""
        late = datetime(2026, 12, 2, 1, 0, tzinfo=UTC)
        at = hand_sort_at(date(2026, 12, 1), date(2026, 12, 2), late, -12 * 60)
        assert at == late


class TestClientDay:
    def test_within_a_day_it_is_believed(self):
        utc = today_utc()
        for delta in (-1, 0, 1):
            day = date.fromordinal(utc.toordinal() + delta)
            assert client_day(day) == day

    def test_further_off_or_missing_it_is_the_utc_date(self):
        utc = today_utc()
        assert client_day(date.fromordinal(utc.toordinal() + 5)) == utc
        assert client_day(None) == utc


class TestTheChatsWords:
    def test_a_page_reading_says_it_came_from_the_page(self):
        point = {
            "price": Decimal("379"),
            "currency": "USD",
            "seen_at": NOW,
            "seen_on": None,
            "source": "check",
            "note": None,
            "user_id": None,
        }
        assert _price_point(point, {}) == {
            "price": 379.0,
            "currency": "USD",
            "on": "2026-12-03",
            "from": "the wish's page",
        }

    def test_a_hand_entered_price_names_who_and_where(self):
        jane = uuid.uuid4()
        point = {
            "price": Decimal("399"),
            "currency": "USD",
            "seen_at": NOW,
            "seen_on": date(2026, 11, 9),
            "source": HAND,
            "note": "In store",
            "user_id": jane,
        }
        out = _price_point(point, {jane: "Jane"})
        assert out["on"] == "2026-11-09"
        assert out["from"] == "entered by hand by Jane"
        assert out["where"] == "In store"
