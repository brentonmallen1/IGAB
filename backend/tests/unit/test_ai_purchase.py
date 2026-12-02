"""The figures around a purchase. Pure, and it is arithmetic on money, so
every edge is stated: the cent that overspends, the zero-cost wish, the
envelope the purchase and a wish would both draw on."""

from decimal import Decimal

import pytest

from igab.ai.purchase import WISHES_SHOWN, purchase_impact

D = Decimal


def wish(name: str, cost: str, **extra) -> dict:
    return {"name": name, "cost": float(cost), **extra}


def impact(amount: str, **kwargs):
    kwargs.setdefault("ready_to_assign", D("0"))
    kwargs.setdefault("envelope", None)
    kwargs.setdefault("wishes", [])
    return purchase_impact(D(amount), **kwargs)


class TestAgainstAnEnvelope:
    def test_what_it_leaves(self):
        out = impact("60", envelope={"name": "Fun Money", "available": 100.0})
        assert out["envelope"] == {
            "name": "Fun Money",
            "available": 100.0,
            "available_after": 40.0,
            "would_overspend": False,
        }
        assert "ready_to_assign" not in out

    def test_spending_it_exactly_is_not_overspending(self):
        out = impact("100.00", envelope={"name": "Fun Money", "available": 100.0})
        assert out["envelope"]["available_after"] == 0.0
        assert out["envelope"]["would_overspend"] is False
        assert "short_by" not in out["envelope"]

    def test_one_cent_over_is(self):
        out = impact("100.01", envelope={"name": "Fun Money", "available": 100.0})
        assert out["envelope"]["would_overspend"] is True
        assert out["envelope"]["short_by"] == 0.01

    def test_an_envelope_already_overspent_goes_further_under(self):
        out = impact("15", envelope={"name": "Dining Out", "available": -45.0})
        assert out["envelope"]["available_after"] == -60.0
        assert out["envelope"]["short_by"] == 60.0

    def test_an_empty_envelope(self):
        out = impact("15", envelope={"name": "Fun Money", "available": 0.0})
        assert out["envelope"]["would_overspend"] is True
        assert out["envelope"]["short_by"] == 15.0

    @pytest.mark.parametrize(
        ("available", "amount", "after"),
        [(0.3, "0.1", 0.2), (1000.1, "0.2", 999.9), (33.33, "11.11", 22.22)],
    )
    def test_floats_from_the_grid_do_not_leak_a_binary_tail(self, available, amount, after):
        out = impact(amount, envelope={"name": "E", "available": available})
        assert out["envelope"]["available_after"] == after

    def test_the_amount_is_money_to_the_cent(self):
        assert impact("19.999", envelope={"name": "E", "available": 50.0})["amount"] == 20.0


class TestAgainstReadyToAssign:
    def test_what_it_leaves_when_no_envelope_is_named(self):
        out = impact("60", ready_to_assign=D("150"))
        assert (out["ready_to_assign"], out["ready_to_assign_after"]) == (150.0, 90.0)
        assert "envelope" not in out

    def test_it_can_go_negative_and_says_so(self):
        out = impact("200", ready_to_assign=D("150"))
        assert out["ready_to_assign_after"] == -50.0
        assert (out["would_go_negative"], out["short_by"]) == (True, 50.0)

    def test_spending_exactly_what_is_unassigned_is_not_negative(self):
        out = impact("150", ready_to_assign=D("150"))
        assert out["ready_to_assign_after"] == 0.0
        assert out["would_go_negative"] is False and "short_by" not in out

    def test_a_negative_ready_to_assign_to_begin_with(self):
        out = impact("10", ready_to_assign=D("-25.50"))
        assert out["ready_to_assign_after"] == -35.5


class TestBesideTheWishes:
    def test_the_purchase_as_a_share_of_each_wish(self):
        out = impact("60", wishes=[wish("Standing desk", "350"), wish("Kayak", "600")])
        assert [(w["name"], w["this_purchase_as_percent_of_cost"]) for w in out["open_wishes"]] == [
            ("Standing desk", 17),
            ("Kayak", 10),
        ]

    def test_a_purchase_bigger_than_a_wish_is_more_than_all_of_it(self):
        out = impact("700", wishes=[wish("Standing desk", "350")])
        assert out["open_wishes"][0]["this_purchase_as_percent_of_cost"] == 200

    @pytest.mark.parametrize(
        ("amount", "cost", "percent"),
        [("12.5", "100", 13), ("12.4", "100", 12), ("0.5", "100", 1), ("0.4", "100", 0)],
    )
    def test_a_half_percent_rounds_up(self, amount, cost, percent):
        """Stated, because the decimal context's default would make 12.5% a 12."""
        out = impact(amount, wishes=[wish("W", cost)])
        assert out["open_wishes"][0]["this_purchase_as_percent_of_cost"] == percent

    def test_a_wish_with_no_cost_has_no_share(self):
        """Nothing to be a share of — not a division by zero, and not 0%."""
        out = impact("60", wishes=[wish("Someday", "0")])
        assert "this_purchase_as_percent_of_cost" not in out["open_wishes"][0]

    def test_it_says_when_a_wish_draws_on_the_same_envelope(self):
        out = impact(
            "60",
            envelope={"name": "Fun Money", "available": 100.0},
            wishes=[wish("Game", "70", same_envelope=True), wish("Desk", "350")],
        )
        same = [w.get("funded_from_the_same_envelope", False) for w in out["open_wishes"]]
        assert same == [True, False]

    def test_no_envelope_named_claims_no_shared_envelope(self):
        out = impact("60", wishes=[wish("Game", "70", same_envelope=True)])
        assert "funded_from_the_same_envelope" not in out["open_wishes"][0]

    def test_why_they_are_waiting_comes_along(self):
        out = impact(
            "60",
            wishes=[wish("Desk", "350", wait_reason="See if I still want it after the move")],
        )
        assert out["open_wishes"][0]["wait_reason"] == "See if I still want it after the move"

    def test_a_long_list_is_cut_and_counted(self):
        wishes = [wish(f"Wish {i}", "10") for i in range(WISHES_SHOWN + 3)]
        out = impact("5", wishes=wishes)
        assert len(out["open_wishes"]) == WISHES_SHOWN
        assert out["open_wishes_not_listed"] == 3

    def test_no_wishes_at_all(self):
        out = impact("5")
        assert out["open_wishes"] == [] and "open_wishes_not_listed" not in out


class TestWhatItIsNot:
    def test_it_says_it_is_not_advice(self):
        note = impact("5")["note"]
        assert "not advice" in note and "theirs to decide" in note

    def test_it_never_says_whether_to_buy(self):
        out = impact("5000", envelope={"name": "E", "available": 1.0})
        assert not {"verdict", "recommendation", "should_buy", "affordable"} & set(out)
