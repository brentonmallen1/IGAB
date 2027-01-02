"""The Dispensable report: what went to envelopes tagged Dispensable, whether
it stayed within what they held, and what it was against the window before.

Every expected figure is written by hand. The household is invented, its
amounts round enough to check on paper, and the reader's day is fixed — the
15th of June 2026 — so the windows are too: the report reads May (31 days), and
the window before it is March 31 to April 30.
"""

from datetime import date
from decimal import Decimal
from uuid import UUID

from igab.repositories.txn_query import TransactionFilters, build_where
from igab.services.dispensable import dispensable
from igab.services.income_split import income_split
from igab.services.report_service import ReportService

from .factories import (
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_payee,
    create_transaction,
    create_transfer,
    create_user,
    tag_with_system_tags,
)

D = Decimal
TODAY = date(2026, 6, 15)
MAY = (date(2026, 5, 1), date(2026, 5, 31))


async def _budget(db_session, owner=None):
    """A budget whose history starts in January, with Coffee tagged
    Dispensable and Groceries not. Returns the pieces a case needs."""
    user = owner or await create_user(db_session)
    budget = await create_budget(db_session, user)
    checking = await create_account(db_session, budget, "Harborstone Checking")
    income = await create_category_group(db_session, budget, "Income", is_system=True)
    everyday = await create_category_group(db_session, budget, "Everyday")
    ready = await create_category(db_session, budget, income, "Ready to Assign")
    coffee = await create_category(db_session, budget, everyday, "Coffee")
    groceries = await create_category(db_session, budget, everyday, "Groceries")
    await tag_with_system_tags(db_session, coffee, "dispensable")
    await create_transaction(
        db_session, budget, checking, "5000.00", date(2026, 1, 2), category=ready
    )
    return {
        "budget": budget,
        "checking": checking,
        "coffee": coffee,
        "groceries": groceries,
        "everyday": everyday,
        "ready": ready,
    }


async def _report(db_session, budget, start=MAY[0], end=MAY[1]):
    return await dispensable(db_session, budget.id, start, end, TODAY)


async def _spend(db_session, h, amount, when=date(2026, 5, 10), category="coffee", **kw):
    return await create_transaction(
        db_session,
        h["budget"],
        kw.pop("account", h["checking"]),
        amount,
        when,
        category=h[category] if category else None,
        **kw,
    )


class TestNothingTagged:
    async def test_an_untagged_budget_has_no_categories_and_empty_figures(self, db_session):
        user = await create_user(db_session)
        budget = await create_budget(db_session, user)
        checking = await create_account(db_session, budget, "Harborstone Checking")
        group = await create_category_group(db_session, budget, "Everyday")
        dining = await create_category(db_session, budget, group, "Dining out")
        await create_transaction(
            db_session, budget, checking, "-45.00", date(2026, 5, 3), category=dining
        )

        r = await _report(db_session, budget)

        assert r["tagged_category_count"] == 0
        assert r["current"] == {
            "total": D("0"),
            "purchases": 0,
            "refunds": 0,
            "average_purchase": None,
        }
        assert (r["categories"], r["payees"], r["purchases"]) == ([], [], [])
        assert (r["assigned"], r["left"], r["over"], r["months_over"]) == (0, 0, 0, 0)


class TestWhatCounts:
    async def test_a_refund_nets_the_total_and_is_not_a_purchase(self, db_session):
        h = await _budget(db_session)
        await _spend(db_session, h, "-40.00")
        await _spend(db_session, h, "10.00")

        cur = (await _report(db_session, h["budget"]))["current"]

        assert cur["total"] == D("30.00")
        assert (cur["purchases"], cur["refunds"]) == (1, 1)
        assert cur["average_purchase"] == D("40.00")

    async def test_a_split_counts_its_dispensable_leg_once(self, db_session):
        h = await _budget(db_session)
        parent = await _spend(db_session, h, "-50.00", category=None, is_split=True)
        await _spend(db_session, h, "-30.00", parent_transaction_id=parent.id)
        await _spend(db_session, h, "-20.00", category="groceries", parent_transaction_id=parent.id)

        r = await _report(db_session, h["budget"])

        assert r["current"]["total"] == D("30.00")
        assert r["current"]["purchases"] == 1
        assert [c["total"] for c in r["categories"]] == [D("30.00")]

    async def test_a_split_with_two_dispensable_legs_is_one_purchase(self, db_session):
        """A purchase is a basket: one visit to Harborstone Market with Coffee
        5.00 and Dining Out 8.00 is one purchase of 13.00 — not two of 6.50."""
        h = await _budget(db_session)
        dining = await create_category(db_session, h["budget"], h["everyday"], "Dining Out")
        await tag_with_system_tags(db_session, dining, "dispensable")
        market = await create_payee(db_session, h["budget"], "Harborstone Market")
        when = date(2026, 5, 3)
        parent = await _spend(
            db_session, h, "-13.00", when=when, category=None, is_split=True, payee=market
        )
        await _spend(db_session, h, "-5.00", when=when, parent_transaction_id=parent.id)
        await create_transaction(
            db_session,
            h["budget"],
            h["checking"],
            "-8.00",
            when,
            category=dining,
            parent_transaction_id=parent.id,
        )

        r = await _report(db_session, h["budget"])

        assert r["current"] == {
            "total": D("13.00"),
            "purchases": 1,
            "refunds": 0,
            "average_purchase": D("13.00"),
        }
        assert [(p["name"], p["purchases"], p["total"]) for p in r["payees"]] == [
            ("Harborstone Market", 1, D("13.00"))
        ]
        [bought] = r["purchases"]
        assert (bought["transaction_id"], bought["amount"]) == (parent.id, D("13.00"))
        assert sorted(bought["category_names"]) == ["Coffee", "Dining Out"]
        assert sorted((c["name"], c["purchases"]) for c in r["categories"]) == [
            ("Coffee", 1),
            ("Dining Out", 1),
        ]

    async def test_a_basket_is_worth_its_dispensable_amount(self, db_session):
        """A 50.00 split at Harborstone Market: Coffee 12.00, Groceries 38.00.
        Only the Coffee leg is Dispensable, so the basket is a 12.00
        purchase — the groceries beside it are not what it spent here. Two
        such visits are 24.00 at the market."""
        h = await _budget(db_session)
        market = await create_payee(db_session, h["budget"], "Harborstone Market")
        for day in (3, 17):
            when = date(2026, 5, day)
            parent = await _spend(
                db_session, h, "-50.00", when=when, category=None, is_split=True, payee=market
            )
            await _spend(db_session, h, "-12.00", when=when, parent_transaction_id=parent.id)
            await _spend(
                db_session,
                h,
                "-38.00",
                when=when,
                category="groceries",
                parent_transaction_id=parent.id,
            )

        r = await _report(db_session, h["budget"])

        assert r["current"]["total"] == D("24.00")
        assert r["current"]["purchases"] == 2
        assert r["current"]["average_purchase"] == D("12.00")
        assert [(p["name"], p["purchases"], p["total"]) for p in r["payees"]] == [
            ("Harborstone Market", 2, D("24.00"))
        ]

    async def test_a_split_netting_a_refund_leg_is_one_purchase_of_the_net(self, db_session):
        """Coffee -30.00 and a Coffee +5.00 return in one basket: one purchase
        of 25.00, netted the way the total is, and no refund."""
        h = await _budget(db_session)
        parent = await _spend(db_session, h, "-25.00", category=None, is_split=True)
        await _spend(db_session, h, "-30.00", parent_transaction_id=parent.id)
        await _spend(db_session, h, "5.00", parent_transaction_id=parent.id)

        cur = (await _report(db_session, h["budget"]))["current"]

        assert (cur["total"], cur["purchases"], cur["average_purchase"]) == (
            D("25.00"),
            1,
            D("25.00"),
        )
        assert cur["refunds"] == 0

    async def test_off_budget_transfers_pending_and_deleted_rows_do_not_count(self, db_session):
        h = await _budget(db_session)
        b = h["budget"]
        brokerage = await create_account(db_session, b, "Harborstone Brokerage", on_budget=False)
        hysa = await create_account(
            db_session, b, "Cascade Point HYSA", on_budget=False, counts_as_savings=True
        )
        card = await create_account(db_session, b, "Sapphire Visa", account_type="credit_card")
        await _spend(db_session, h, "-12.00")  # the one that counts
        await _spend(db_session, h, "-70.00", account=brokerage)
        await create_transfer(
            db_session, b, h["checking"], hysa, "200.00", MAY[0], category=h["coffee"]
        )
        await create_transfer(db_session, b, h["checking"], card, "300.00", MAY[0])
        await _spend(db_session, h, "-9.00", cleared="pending")
        await _spend(db_session, h, "-8.00", is_deleted=True)

        cur = (await _report(db_session, h["budget"]))["current"]

        assert cur["total"] == D("12.00")
        assert cur["purchases"] == 1

    async def test_an_essential_envelope_tagged_dispensable_counts_here_and_income_split_is_unmoved(
        self, db_session
    ):
        """Dispensable is chosen and Discretionary inferred; neither reads the
        other. Tagging an Essential envelope (Groceries) and an untagged one
        (Takeout) Dispensable leaves Income Split exactly as it was: Groceries
        stays a need, Takeout a chosen want."""
        h = await _budget(db_session)
        takeout = await create_category(db_session, h["budget"], h["everyday"], "Takeout")
        await tag_with_system_tags(db_session, h["groceries"], "essential")
        await _spend(db_session, h, "3000.00", category="ready")
        await _spend(db_session, h, "-400.00", category="groceries")
        await _spend(db_session, h, "-60.00", category=None, account=h["checking"])
        await create_transaction(
            db_session, h["budget"], h["checking"], "-35.00", MAY[0], category=takeout
        )
        before = await income_split(db_session, h["budget"].id, *MAY, TODAY)

        await tag_with_system_tags(db_session, h["groceries"], "dispensable")
        await tag_with_system_tags(db_session, takeout, "dispensable")
        after = await income_split(db_session, h["budget"].id, *MAY, TODAY)
        r = await _report(db_session, h["budget"])

        assert after == before
        assert before["needs"]["total"] == D("400.00")
        assert [x["name"] for x in before["wants"]["chosen"]] == ["Takeout"]
        assert r["tagged_category_count"] == 3
        assert r["current"]["total"] == D("435.00")


class TestTheWindowBefore:
    async def test_it_is_the_same_length_and_ends_the_day_before(self, db_session):
        h = await _budget(db_session)
        await _spend(db_session, h, "-1.00", when=date(2026, 3, 30))  # one day too early
        await _spend(db_session, h, "-10.00", when=date(2026, 3, 31))
        await _spend(db_session, h, "-20.00", when=date(2026, 4, 30))
        await _spend(db_session, h, "-40.00", when=date(2026, 5, 1))

        r = await _report(db_session, h["budget"])

        assert (r["previous_start"], r["previous_end"]) == (date(2026, 3, 31), date(2026, 4, 30))
        assert r["previous"]["total"] == D("30.00")
        assert r["previous"]["purchases"] == 2
        assert r["current"]["total"] == D("40.00")
        coffee = r["categories"][0]
        assert (coffee["total"], coffee["previous_total"]) == (D("40.00"), D("30.00"))

    async def test_nothing_spent_before_reads_zero_not_missing(self, db_session):
        """History covers the window before, so it is a real zero. The page
        draws no percentage from a zero (`spendingDelta`)."""
        h = await _budget(db_session)
        await _spend(db_session, h, "-40.00")

        r = await _report(db_session, h["budget"])

        assert r["previous"]["total"] == D("0")
        assert r["previous"]["average_purchase"] is None
        assert r["categories"][0]["previous_total"] == D("0")

    async def test_a_window_before_the_history_is_none(self, db_session):
        """The history starts on January 2nd. February's predecessor (January
        4 to 31) lies inside the first month, so it is read; January's
        (December) lies before it, so there is none — not a zero."""
        h = await _budget(db_session)
        await _spend(db_session, h, "-40.00", when=date(2026, 1, 20))

        feb = await _report(db_session, h["budget"], date(2026, 2, 1), date(2026, 2, 28))
        jan = await _report(db_session, h["budget"], date(2026, 1, 1), date(2026, 1, 31))

        assert feb["previous"]["total"] == D("40.00")
        assert jan["previous"] is None
        assert jan["previous_start"] is None
        assert jan["categories"][0]["previous_total"] is None

    async def test_a_start_before_the_history_is_clamped(self, db_session):
        h = await _budget(db_session)
        r = await _report(db_session, h["budget"], date(2025, 6, 1), MAY[1])
        assert r["clamped"] is True
        assert r["start_date"] == date(2026, 1, 1)
        assert r["previous"] is None


class TestAddingUp:
    """A large total has to be traceable: every list accounts for all of it."""

    async def test_months_payees_categories_and_purchases_account_for_the_total(self, db_session):
        h = await _budget(db_session)
        cafe = await create_payee(db_session, h["budget"], "Corner Cafe")
        kiosk = await create_payee(db_session, h["budget"], "Station Kiosk")
        await tag_with_system_tags(db_session, h["groceries"], "dispensable")
        await _spend(db_session, h, "-4.50", payee=cafe, when=date(2026, 4, 2))
        await _spend(db_session, h, "-5.50", payee=cafe)
        await _spend(db_session, h, "-60.00", payee=kiosk, category="groceries")
        await _spend(db_session, h, "-7.00")  # names no payee
        await _spend(db_session, h, "2.00", payee=cafe)  # a refund

        r = await _report(db_session, h["budget"], date(2026, 4, 1), MAY[1])

        # 4.50 + 5.50 + 60 + 7 - 2
        assert r["current"]["total"] == D("75.00")
        assert [(m["month"], m["total"], m["purchases"]) for m in r["monthly"]] == [
            (date(2026, 4, 1), D("4.50"), 1),
            (date(2026, 5, 1), D("70.50"), 3),
        ]
        assert [(p["name"], p["total"], p["purchases"]) for p in r["payees"]] == [
            ("Station Kiosk", D("60.00"), 1),
            ("Corner Cafe", D("8.00"), 2),
            (None, D("7.00"), 1),
        ]
        assert r["payees"][1]["average_purchase"] == D("5.00")
        assert [(c["name"], c["total"]) for c in r["categories"]] == [
            ("Groceries", D("60.00")),
            ("Coffee", D("15.00")),
        ]
        assert [p["amount"] for p in r["purchases"]] == [
            D("60.00"),
            D("7.00"),
            D("5.50"),
            D("4.50"),
        ]

    async def test_every_month_of_a_long_range_is_listed_not_the_last_twelve(self, db_session):
        """All Time drew twelve months under a total that covered years, so
        nothing on the page added up to it."""
        h = await _budget(db_session)
        await _spend(db_session, h, "-10.00", when=date(2024, 3, 3))
        await _spend(db_session, h, "-15.00")

        r = await _report(db_session, h["budget"], date(2000, 1, 1), MAY[1])

        assert (r["start_date"], r["clamped"]) == (date(2024, 3, 1), True)
        assert len(r["monthly"]) == 27  # March 2024 to May 2026
        assert sum(m["total"] for m in r["monthly"]) == r["current"]["total"] == D("25.00")

    async def test_a_purchase_says_where_when_and_what(self, db_session):
        h = await _budget(db_session)
        cafe = await create_payee(db_session, h["budget"], "Corner Cafe")
        txn = await _spend(db_session, h, "-18.25", payee=cafe, memo="Beans")

        [p] = (await _report(db_session, h["budget"]))["purchases"]

        assert p == {
            "transaction_id": txn.id,
            "account_id": h["checking"].id,
            "date": date(2026, 5, 10),
            "payee_name": "Corner Cafe",
            "memo": "Beans",
            "category_ids": [h["coffee"].id],
            "category_names": ["Coffee"],
            "amount": D("18.25"),
        }

    async def test_a_payee_is_set_against_the_window_before(self, db_session):
        h = await _budget(db_session)
        cafe = await create_payee(db_session, h["budget"], "Corner Cafe")
        await _spend(db_session, h, "-9.00", payee=cafe, when=date(2026, 4, 20))
        await _spend(db_session, h, "-12.00", payee=cafe)

        [p] = (await _report(db_session, h["budget"]))["payees"]

        assert (p["total"], p["previous_total"]) == (D("12.00"), D("9.00"))

    async def test_the_average_month_leaves_the_running_month_out(self, db_session):
        h = await _budget(db_session)
        await _spend(db_session, h, "-30.00", when=date(2026, 4, 3))
        await _spend(db_session, h, "-50.00")
        await _spend(db_session, h, "-4.00", when=date(2026, 6, 2))
        await _spend(db_session, h, "-99.00", when=date(2026, 6, 20))  # after today

        r = await _report(db_session, h["budget"], date(2026, 4, 1), date(2026, 6, 30))
        june = await _report(db_session, h["budget"], date(2026, 6, 1), date(2026, 6, 30))

        assert r["current"]["total"] == D("84.00")
        assert r["average_month"] == D("40.00")
        assert [m["partial"] for m in r["monthly"]] == [False, False, True]
        assert june["average_month"] is None

    async def test_the_running_month_is_partial_through_its_last_day(self, db_session):
        h = await _budget(db_session)
        await _spend(db_session, h, "-30.00", when=date(2026, 4, 3))
        await _spend(db_session, h, "-50.00")

        last_day = await dispensable(
            db_session, h["budget"].id, date(2026, 4, 1), date(2026, 5, 31), today=date(2026, 5, 31)
        )
        next_day = await dispensable(
            db_session, h["budget"].id, date(2026, 4, 1), date(2026, 5, 31), today=date(2026, 6, 1)
        )

        assert [m["partial"] for m in last_day["monthly"]] == [False, True]
        assert last_day["average_month"] == D("30.00")
        assert [m["partial"] for m in next_day["monthly"]] == [False, False]
        assert next_day["average_month"] == D("40.00")

    async def test_a_range_that_cuts_a_month_reads_the_whole_month(self, db_session):
        """An assignment is a month's, so half of May's spending cannot be
        held to it. The dates served are the ones read."""
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 5, "40.00")
        await _spend(db_session, h, "-10.00", when=date(2026, 5, 2))
        await _spend(db_session, h, "-25.00", when=date(2026, 5, 28))

        r = await _report(db_session, h["budget"], date(2026, 5, 10), date(2026, 5, 20))

        assert (r["start_date"], r["end_date"]) == MAY
        assert (r["current"]["total"], r["assigned"], r["left"]) == (
            D("35.00"),
            D("40.00"),
            D("5.00"),
        )


async def _assign(db_session, h, category, month, amount):
    await create_budget_assignment(
        db_session, h["budget"], h[category], date(2026, month, 1), amount
    )


def _plan(months):
    return [(m["assigned"], m["total"], m["left"], m["over"]) for m in months]


class TestStayingWithin:
    async def test_saving_up_for_a_purchase_is_not_overspending(self, db_session):
        """50 a month for three months, then a 140 purchase in May. May spent
        almost three times its own assignment, and all of it was there: what is
        left climbs to 150, then drops to 60, and no month is over."""
        h = await _budget(db_session)
        for month in (2, 3, 4, 5):
            await _assign(db_session, h, "coffee", month, "50.00")
        await _spend(db_session, h, "-140.00")

        r = await _report(db_session, h["budget"], date(2026, 2, 1), MAY[1])

        assert _plan(r["monthly"]) == [
            (D("50.00"), D("0"), D("50.00"), D("0")),
            (D("50.00"), D("0"), D("100.00"), D("0")),
            (D("50.00"), D("0"), D("150.00"), D("0")),
            (D("50.00"), D("140.00"), D("60.00"), D("0")),
        ]
        assert (r["assigned"], r["left"]) == (D("200.00"), D("60.00"))
        assert (r["over"], r["months_over"]) == (D("0"), 0)
        # A category's figure is the balance now, not any earlier month's.
        [coffee] = r["categories"]
        assert (coffee["assigned"], coffee["left"]) == (D("200.00"), D("60.00"))

    async def test_money_saved_before_the_range_still_counts(self, db_session):
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 2, "200.00")
        await _spend(db_session, h, "-140.00")

        r = await _report(db_session, h["budget"])

        assert _plan(r["monthly"]) == [(D("0"), D("140.00"), D("60.00"), D("0"))]

    async def test_over_is_what_the_savings_did_not_cover_and_starts_again_next_month(
        self, db_session
    ):
        """April: 30 assigned, 100 spent, so 70 over. Ready to Assign covers
        it, and May starts from nothing: 20 assigned, 25 spent, 5 over."""
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 4, "30.00")
        await _spend(db_session, h, "-100.00", when=date(2026, 4, 9))
        await _assign(db_session, h, "coffee", 5, "20.00")
        await _spend(db_session, h, "-25.00")

        r = await _report(db_session, h["budget"], date(2026, 3, 1), MAY[1])

        assert _plan(r["monthly"]) == [
            (D("0"), D("0"), D("0"), D("0")),
            (D("30.00"), D("100.00"), D("-70.00"), D("70.00")),
            (D("20.00"), D("25.00"), D("-5.00"), D("5.00")),
        ]
        assert (r["over"], r["months_over"]) == (D("75.00"), 2)

    async def test_one_envelopes_savings_do_not_hide_anothers_overspending(self, db_session):
        """Added up, Groceries' 100 would cover Coffee's 15. Each envelope
        answers for itself, and the categories' over adds up to the month's."""
        h = await _budget(db_session)
        await tag_with_system_tags(db_session, h["groceries"], "dispensable")
        await _assign(db_session, h, "groceries", 5, "100.00")
        await _spend(db_session, h, "-15.00")

        r = await _report(db_session, h["budget"])

        assert (r["over"], r["left"]) == (D("15.00"), D("85.00"))
        assert [(c["name"], c["assigned"], c["left"], c["over"]) for c in r["categories"]] == [
            ("Coffee", D("0"), D("-15.00"), D("15.00")),
            ("Groceries", D("100.00"), D("100.00"), D("0")),
        ]

    async def test_an_envelope_only_holding_money_is_listed_with_what_it_holds(self, db_session):
        """Saved in February, nothing assigned or spent in May: no ledger row
        in the window, and its 80 is still part of what is left."""
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 2, "80.00")

        r = await _report(db_session, h["budget"])

        assert r["left"] == D("80.00")
        assert [(c["name"], c["total"], c["left"]) for c in r["categories"]] == [
            ("Coffee", D("0"), D("80.00"))
        ]

    async def test_rounding_is_not_overspending(self, db_session):
        """Plan vs Spent's own tolerance (`plan.OVER_BY_AT_LEAST`): 60 cents
        short is not a month over, in the count or in the amount."""
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 5, "20.00")
        await _spend(db_session, h, "-20.60")

        r = await _report(db_session, h["budget"])

        assert (r["left"], r["over"], r["months_over"]) == (D("-0.60"), D("0"), 0)

    async def test_it_agrees_with_plan_vs_spent_but_for_the_running_month(self, db_session):
        """One rule for over. The single difference is deliberate: Plan vs
        Spent gives the running month no verdict, and this report does."""
        h = await _budget(db_session)
        await _assign(db_session, h, "coffee", 4, "30.00")
        await _spend(db_session, h, "-100.00", when=date(2026, 4, 9))
        await _spend(db_session, h, "-9.00", when=date(2026, 6, 3))

        mine = await _report(db_session, h["budget"], date(2026, 4, 1), TODAY)
        theirs = await ReportService(db_session).plan_vs_spent(
            h["budget"].id, 2, TODAY, [h["coffee"].id]
        )

        [row] = theirs["categories"]
        assert [(m["month"], m["left"]) for m in mine["monthly"]] == [
            (c["month"], c["left"]) for c in row["monthly"]
        ]
        assert [m["over"] > 0 for m in mine["monthly"]] == [True, False, True]
        assert [c["over"] for c in row["monthly"]] == [True, False, False]


class TestTheDrill:
    async def test_the_flag_lists_the_rows_the_total_counts(self, api_client, db_session):
        h = await _budget(db_session, api_client.test_user)
        hysa = await create_account(
            db_session, h["budget"], "Cascade Point HYSA", on_budget=False, counts_as_savings=True
        )
        await _spend(db_session, h, "-40.00")
        await _spend(db_session, h, "10.00")
        await _spend(db_session, h, "-55.00", category="groceries")
        await create_transfer(
            db_session, h["budget"], h["checking"], hysa, "200.00", MAY[0], category=h["coffee"]
        )
        await db_session.commit()
        params = {"start_date": MAY[0].isoformat(), "end_date": MAY[1].isoformat()}

        report = await api_client.get(
            f"/api/v1/{h['budget'].id}/reports/dispensable",
            params={**params, "client_today": TODAY.isoformat()},
        )
        drill = await api_client.get(
            f"/api/v1/{h['budget'].id}/transactions",
            params={**params, "scope": "leaf", "dispensable": "true"},
        )

        assert report.status_code == 200, report.text
        assert D(str(report.json()["current"]["total"])) == D("30.00")
        assert drill.status_code == 200, drill.text
        assert D(str(drill.json()["total_amount"])) == D("-30.00")

    def test_the_flag_asks_for_the_class_joins(self):
        plain = build_where(UUID(int=0), TransactionFilters(), scope="leaf")
        flagged = build_where(UUID(int=0), TransactionFilters(dispensable=True), scope="leaf")
        assert plain.class_joins is False
        assert flagged.class_joins is True
        assert len(flagged.where) == len(plain.where) + 1
