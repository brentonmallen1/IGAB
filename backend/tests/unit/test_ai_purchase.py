"""The figures around a purchase. Pure, and it is arithmetic on money, so
every edge is stated: the cent that overspends, the similar items it would
join, the priority waiting on the same envelope."""

import uuid
from decimal import Decimal

import pytest

from igab.ai.purchase import purchase_impact
from igab.guide.wishlist import PriorityShare

D = Decimal


def wish(name: str, price: str, **extra) -> dict:
    return {"name": name, "price": float(price), **extra}


def impact(amount: str, **kwargs):
    kwargs.setdefault("ready_to_assign", D("0"))
    kwargs.setdefault("envelope", None)
    kwargs.setdefault("similar", [])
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


class TestBesideWhatIsAlreadyWanted:
    """The Chat board's answer: a $90 stove from Trailhead beside the tent
    and the poles already on the list."""

    TENT = wish(
        "Ultralight tent, 2-person",
        "389",
        owner="household",
        priority=True,
        cooling_days_left=12,
        tags=["Outdoors"],
        like_it="the same vendor",
    )
    POLES = wish(
        "Trekking poles",
        "119",
        owner="Jane Doe",
        days_past_cooling=5,
        tags=["Outdoors", "Hiking"],
        like_it="the same vendor",
    )

    def test_what_it_would_join_and_what_they_come_to_together(self):
        out = impact("90", similar=[self.TENT, self.POLES])
        assert [s["name"] for s in out["similar"]] == [
            "Ultralight tent, 2-person",
            "Trekking poles",
        ]
        # 389 + 119 + 90, stated so the model never adds.
        assert out["together_with_similar"] == 598.0

    def test_how_many_are_still_cooling_off(self):
        """The tent has 12 days left; the poles are 5 days past theirs."""
        assert impact("90", similar=[self.TENT, self.POLES])["similar_still_cooling"] == 1

    def test_the_tags_they_carry_to_offer_for_the_add(self):
        out = impact("90", similar=[self.TENT, self.POLES])
        assert out["tags_on_similar"] == ["Hiking", "Outdoors"]

    def test_a_similar_item_with_no_price_yet_adds_nothing(self):
        out = impact("90", similar=[wish("Camp mug", "0", like_it="a close name")])
        assert out["together_with_similar"] == 90.0

    def test_the_cents_add_up(self):
        out = impact("0.10", similar=[wish("A", "0.20"), wish("B", "33.33")])
        assert out["together_with_similar"] == 33.63

    def test_nothing_like_it_says_nothing(self):
        out = impact("90")
        assert not {"similar", "similar_still_cooling", "together_with_similar"} & set(out)

    def test_the_priority_on_the_same_envelope_and_what_it_would_leave(self):
        """Hobbies holds $420; the stove would leave $330 of the tent's $389."""
        share = PriorityShare(
            item_id=uuid.uuid4(),
            name="Ultralight tent, 2-person",
            price=D("389"),
            available=D("420"),
            left_after=D("330"),
        )
        out = impact(
            "90",
            envelope={
                "name": "Hobbies",
                "group": "Fun",
                "available": 420.0,
                "from_similar": "Ultralight tent, 2-person",
            },
            similar=[self.TENT],
            priority=share,
            priority_owner="household",
        )
        assert out["priority_on_this_envelope"] == {
            "name": "Ultralight tent, 2-person",
            "owner": "household",
            "price": 389.0,
            "envelope_holds": 420.0,
            "left_toward_it_after": 330.0,
        }
        # Not named by them: the answer says whose envelope it borrowed.
        assert out["envelope"]["named_by"] == "Ultralight tent, 2-person"
        assert out["envelope"]["available_after"] == 330.0

    def test_no_priority_no_priority_line(self):
        out = impact("90", envelope={"name": "Hobbies", "available": 420.0})
        assert "priority_on_this_envelope" not in out
        assert "named_by" not in out["envelope"]


class TestWhatItIsNot:
    def test_it_says_it_is_not_advice(self):
        note = impact("5")["note"]
        assert "not advice" in note and "theirs to decide" in note

    def test_it_never_says_whether_to_buy(self):
        out = impact("5000", envelope={"name": "E", "available": 1.0})
        assert not {"verdict", "recommendation", "should_buy", "affordable"} & set(out)

    def test_it_tells_the_model_never_to_say_they_can_afford_it(self):
        assert "Never say or imply they can afford it" in impact("5")["note"]

    def test_where_the_money_could_come_from_is_framed_as_a_trade(self):
        """Offering envelopes is deliberate: buying means giving something up
        elsewhere, so the cost reads as more than the price. The model is told
        to name each as a trade, never as "you can cover it"."""
        note = impact("5")["note"]
        assert "Name each as a trade" in note
        assert "more than the price" in note

    def test_no_queue_of_open_wishes_any_more(self):
        """The old answer compared the purchase with every open wish as a
        share of its price — a funding queue the wishlist no longer has."""
        out = impact("60", similar=[wish("Desk", "350")])
        assert not {"open_wishes", "open_wishes_not_listed"} & set(out)
        assert "this_purchase_as_percent_of_price" not in out["similar"][0]


def env(group: str, name: str, available: str, own: bool = False) -> dict:
    return {"group": group, "name": name, "available": float(available), "own": own}


#: Jane's Fun Money can't carry $249 alone; Electronics can.
BUDGET = [
    env("Jane", "Fun Money", "180", own=True),
    env("Sam", "Fun Money", "55"),
    env("Everyday", "Electronics", "310"),
    env("Everyday", "Groceries", "187.20"),
    env("Bills", "Rent", "1200"),
    env("Everyday", "Dining Out", "-21.40"),
]


class TestWhatCouldPay:
    def test_their_own_first_even_when_it_falls_short_then_those_that_cover_it(self):
        out = impact("249", candidates=BUDGET)
        assert [r["envelope"] for r in out["could_pay"]] == [
            "Jane / Fun Money",
            "Everyday / Electronics",
            "Bills / Rent",
        ]

    def test_the_closest_fit_first_so_big_funds_never_crowd_out_the_one_that_fits(self):
        """Fullest first kept eight $900 funds and dropped Electronics."""
        funds = [env("Annual", f"Fund {i}", "900") for i in range(9)]
        out = impact("249", candidates=[*funds, env("Everyday", "Electronics", "310")])
        assert out["could_pay"][0]["envelope"] == "Everyday / Electronics"

    def test_each_with_what_it_would_have_left(self):
        rows = {r["envelope"]: r for r in impact("249", candidates=BUDGET)["could_pay"]}
        assert rows["Jane / Fun Money"] == {
            "envelope": "Jane / Fun Money",
            "available": 180.0,
            "available_after": -69.0,
            "covers_it": False,
            "own": True,
        }
        assert rows["Everyday / Electronics"]["available_after"] == 61.0
        assert rows["Everyday / Electronics"]["covers_it"] is True

    def test_exactly_enough_covers_it(self):
        rows = {r["envelope"]: r for r in impact("310", candidates=BUDGET)["could_pay"]}
        assert rows["Everyday / Electronics"]["available_after"] == 0.0
        assert rows["Everyday / Electronics"]["covers_it"] is True

    def test_one_cent_short_is_not_offered_unless_it_is_their_own(self):
        rows = [r["envelope"] for r in impact("310.01", candidates=BUDGET)["could_pay"]]
        assert "Everyday / Electronics" not in rows
        assert "Jane / Fun Money" in rows

    def test_an_overspent_envelope_is_not_offered_unless_it_is_their_own(self):
        rows = [r["envelope"] for r in impact("0.01", candidates=BUDGET)["could_pay"]]
        assert "Everyday / Dining Out" not in rows
        own_and_over = [env("Jane", "Fun Money", "-5", own=True)]
        assert impact("1", candidates=own_and_over)["could_pay"][0]["available_after"] == -6.0

    def test_the_envelope_already_named_is_not_offered_again(self):
        out = impact(
            "100",
            envelope={"name": "Electronics", "group": "Everyday", "available": 310.0},
            candidates=BUDGET,
        )
        assert "Everyday / Electronics" not in [r["envelope"] for r in out["could_pay"]]

    def test_capped_so_the_few_that_fit_are_not_buried(self):
        many = [env("G", f"E{i:02d}", "500") for i in range(20)]
        out = impact("10", candidates=many)
        assert len(out["could_pay"]) == 8

    def test_no_candidates_no_list(self):
        assert "could_pay" not in impact("10")


class TestASplit:
    def test_what_their_own_has_and_the_rest_from_elsewhere(self):
        out = impact("249", candidates=BUDGET, ready_to_assign=D("40"))
        assert out["split"] == {
            "first": "Jane / Fun Money",
            "takes_all_of_it": 180.0,
            "rest": 69.0,
            "rest_from": [
                {"envelope": "Everyday / Groceries", "available": 187.2, "available_after": 118.2},
                {
                    "envelope": "Everyday / Electronics",
                    "available": 310.0,
                    "available_after": 241.0,
                },
                {"envelope": "Bills / Rent", "available": 1200.0, "available_after": 1131.0},
            ],
        }
        # $40 unassigned cannot make up $69.
        assert "or_rest_from_ready_to_assign" not in out["split"]

    def test_ready_to_assign_offered_when_it_holds_the_rest(self):
        out = impact("200", candidates=BUDGET, ready_to_assign=D("40"))
        assert out["split"]["rest"] == 20.0
        assert out["split"]["or_rest_from_ready_to_assign"] == {
            "ready_to_assign": 40.0,
            "ready_to_assign_after": 20.0,
        }

    def test_from_the_envelope_named_when_one_is(self):
        out = impact(
            "100",
            envelope={"name": "Fun Money", "group": "Sam", "available": 55.0},
            candidates=BUDGET,
        )
        assert (out["split"]["first"], out["split"]["rest"]) == ("Sam / Fun Money", 45.0)

    def test_none_when_it_covers_it(self):
        assert "split" not in impact("100", candidates=BUDGET)

    def test_none_from_an_envelope_with_nothing_to_give(self):
        broke = [env("Jane", "Fun Money", "0", own=True), env("Everyday", "Electronics", "310")]
        assert "split" not in impact("50", candidates=broke)

    def test_the_cents_add_up(self):
        out = impact(
            "100.01", candidates=[env("Jane", "Fun", "33.33", own=True), env("X", "Y", "70")]
        )
        assert out["split"]["rest"] == 66.68
        assert out["split"]["rest_from"][0]["available_after"] == 3.32


class TestSpendable:
    """Which of the month's envelopes a purchase could come from."""

    GRID = {
        "groups": [
            {
                "group": "Jane",
                "categories": [{"category": "Fun Money", "available": 180.0}],
            },
            {
                "group": "Credit Card Payments",
                "categories": [
                    {
                        "category": "Sapphire Visa",
                        "available": 900.0,
                        "reserved_for": "card payment",
                    }
                ],
            },
            {
                "group": "Debts",
                "categories": [
                    {
                        "category": "Harborstone loan",
                        "available": 400.0,
                        "reserved_for": "debt payment",
                    }
                ],
            },
            {
                "group": "Income",
                "categories": [{"category": "Paycheck", "available": None}],
            },
            {
                "group": "Everyday",
                "categories": [
                    {"category": "Electronics", "available": 310.0},
                    {"category": "Gift card", "available": 50.0, "not_assignable": True},
                ],
            },
        ]
    }

    def test_never_money_already_promised_or_income(self):
        from igab.ai.tools.wish_handlers import spendable

        names = [c["name"] for c in spendable(self.GRID, "Jane Doe")]
        assert names == ["Fun Money", "Electronics"]

    def test_their_own_by_name(self):
        from igab.ai.tools.wish_handlers import spendable

        own = {c["name"]: c["own"] for c in spendable(self.GRID, "Jane Doe")}
        assert own == {"Fun Money": True, "Electronics": False}

    def test_tagged_savings_is_not_offered(self):
        from igab.ai.tools.wish_handlers import spendable

        camera = {"category": "Camera", "available": 500.0, "savings": True}
        grid = {"groups": [{"group": "Everyday", "categories": [camera]}]}
        assert spendable(grid, None) == []

    def test_their_own_stays_even_with_a_job(self):
        """A subscription out of Jane's Fun Money, or a name like "Fun Fund",
        does not hide the first place she looks."""
        from igab.ai.tools.wish_handlers import spendable

        grid = {
            "groups": [
                {
                    "group": "Jane",
                    "categories": [
                        {"category": "Fun Money", "available": 180.0},
                        {"category": "Fun Fund", "available": 40.0},
                    ],
                }
            ]
        }
        kept = spendable(grid, "Jane Doe", frozenset({"Jane / Fun Money"}))
        assert [c["name"] for c in kept] == ["Fun Money", "Fun Fund"]
        assert spendable(grid, None, frozenset({"Jane / Fun Money"})) == []

    def test_nobody_s_own_when_nobody_is_asking(self):
        from igab.ai.tools.wish_handlers import spendable

        assert not any(c["own"] for c in spendable(self.GRID, None))


class TestMoneyBeingKept:
    @pytest.mark.parametrize(
        ("group", "name"),
        [
            ("Savings Goals", "Vacation"),
            ("Savings Goals", "New Laptop"),
            ("Long term", "General Savings"),
            ("Long term", "Emergency Fund"),
            ("Long term", "Investing"),
            ("Long term", "Retirement"),
            ("Long term", "Car sinking fund"),
        ],
    )
    def test_is_not_offered(self, group, name):
        from igab.ai.tools.wish_handlers import spendable

        grid = {
            "groups": [{"group": group, "categories": [{"category": name, "available": 500.0}]}]
        }
        assert spendable(grid, None) == []

    @pytest.mark.parametrize(
        ("group", "name"),
        [("Jane", "Fun Money"), ("Everyday", "Shopping"), ("Fun", "Fundraiser dinner")],
    )
    def test_spending_money_is(self, group, name):
        from igab.ai.tools.wish_handlers import spendable

        grid = {
            "groups": [{"group": group, "categories": [{"category": name, "available": 500.0}]}]
        }
        assert [c["name"] for c in spendable(grid, None)] == [name]
