"""Several photos of one receipt, read against each other — every rule by name."""

from datetime import date
from decimal import Decimal

import pytest

from igab.domain.receipt_crosscheck import Crosscheck, ViewRead, crosscheck

D = Decimal
DAY = date(2026, 12, 18)


def read(
    total: str = "-42.17",
    *,
    day: date | None = DAY,
    payee: str | None = "Harborstone Market",
    card: str | None = "4417",
    adds_up: bool = False,
) -> ViewRead:
    return ViewRead(total=D(total), date=day, payee=payee, card_last4=card, items_add_up=adds_up)


class TestAgreement:
    def test_two_views_that_agree_confirm_the_receipt(self):
        # Given two photos read alike
        # When they are cross-checked
        check = crosscheck([read(), read()])
        # Then every field is agreed, nothing differs, and the read is confirmed
        assert check.agreed == ("total", "date", "payee", "card_last4")
        assert check.differed == {}
        assert check.confirmed is True
        assert check.values["total"] == D("-42.17")

    def test_payee_casing_and_spacing_still_agree(self):
        check = crosscheck([read(payee="Harborstone Market"), read(payee="HARBORSTONE  market ")])
        assert "payee" in check.agreed
        # The first view's spelling is kept.
        assert check.values["payee"] == "Harborstone Market"

    def test_agreeing_totals_keep_the_items_of_the_view_that_adds_up(self):
        check = crosscheck([read(), read(adds_up=True)])
        assert check.chosen == 1
        assert "total" in check.agreed


class TestTotalsDiffer:
    def test_the_view_whose_items_add_up_picks_the_total(self):
        # Given the second view's line items add up to its own total
        check = crosscheck([read("-4.21"), read("-42.17", adds_up=True)])
        # Then its total wins, its items are kept, and the total is flagged
        assert check.values["total"] == D("-42.17")
        assert check.chosen == 1
        assert check.differed["total"] == (D("-4.21"), D("-42.17"))
        assert check.confirmed is False

    def test_with_no_item_sums_the_majority_wins(self):
        check = crosscheck([read("-4.21"), read("-42.17"), read("-42.17")])
        assert check.values["total"] == D("-42.17")
        assert check.chosen == 1
        assert "total" in check.differed

    def test_a_one_to_one_split_takes_the_first_and_flags_it(self):
        check = crosscheck([read("-42.17"), read("-24.17")])
        assert check.values["total"] == D("-42.17")
        assert check.chosen == 0
        assert check.differed["total"] == (D("-42.17"), D("-24.17"))

    def test_a_cent_apart_is_a_different_total(self):
        check = crosscheck([read("-42.17"), read("-42.18")])
        assert "total" in check.differed
        assert "total" not in check.agreed

    def test_two_views_that_add_up_but_disagree_fall_to_the_majority(self):
        check = crosscheck(
            [read("-4.21", adds_up=True), read("-42.17", adds_up=True), read("-42.17")]
        )
        assert check.values["total"] == D("-42.17")


class TestMissingFields:
    def test_a_field_one_view_missed_comes_from_the_view_that_read_it(self):
        # Given the card ending is legible in only the second photo
        check = crosscheck([read(card=None), read(card="4417")])
        # Then the receipt has it, and it is neither agreed nor differing
        assert check.values["card_last4"] == "4417"
        assert "card_last4" not in check.agreed
        assert "card_last4" not in check.differed

    def test_a_date_only_one_view_read_is_not_confirmation(self):
        check = crosscheck([read(day=None), read()])
        assert check.values["date"] == DAY
        assert check.confirmed is False

    def test_a_field_no_view_read_stays_empty(self):
        check = crosscheck([read(payee=None), read(payee=None)])
        assert check.values["payee"] is None


class TestOneView:
    def test_one_view_decides_nothing(self):
        check = crosscheck([read()])
        assert check == Crosscheck(chosen=0, values=check.values, views=1)
        assert check.agreed == () and check.differed == {}
        assert check.confirmed is False

    def test_no_views_is_a_programming_error(self):
        with pytest.raises(ValueError):
            crosscheck([])


def test_the_record_names_every_view_and_the_chosen_value():
    check = crosscheck([read("-42.17", day=None), read("-24.17", adds_up=True)])
    assert check.as_json() == {
        "views": 2,
        "agreed": ["payee", "card_last4"],
        "differed": {"total": ["-42.17", "-24.17"]},
        "chosen": {"total": "-24.17"},
        "confirmed": False,
    }
