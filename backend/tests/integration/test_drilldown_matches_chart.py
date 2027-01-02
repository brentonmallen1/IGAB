"""A drill-down must total what the chart that opened it totalled.

Once the charts moved onto the activity-class partition, an "Expenses" bar
meant SPENDING while its drill-down still listed every negative row — so an
$800 bar opened a panel totalling $1,800, showing the user a list that
contradicts the number they clicked. The drill path had no class parameter, so
this could not be fixed on the client.
"""

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from igab.db.models import Account, Category
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.report_basics import income_by_source
from igab.services.report_service import ReportService

from .factories import (
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_payee,
    create_transaction,
    create_user,
)

TODAY = date.today()
MONTH_START = TODAY.replace(day=1)


async def _world(db_session, owner=None):
    user = owner or await create_user(db_session)
    budget = await create_budget(db_session, user)
    checking = await create_account(db_session, budget, "Checking", on_budget=True)
    brokerage = await create_account(
        db_session, budget, "Brokerage", account_type="investment", on_budget=False
    )
    inflow = await create_category_group(db_session, budget, "Inflow", is_system=True)
    rta = await create_category(db_session, budget, inflow, "Ready to Assign")
    everyday = await create_category_group(db_session, budget, "Everyday")
    groceries = await create_category(db_session, budget, everyday, "Groceries")
    investing = await create_category(db_session, budget, everyday, "Investing")

    await create_transaction(db_session, budget, checking, "5000.00", TODAY, category=rta)
    await create_transaction(db_session, budget, checking, "-800.00", TODAY, category=groceries)
    out = await create_transaction(
        db_session, budget, checking, "-1000.00", TODAY, category=investing
    )
    into = await create_transaction(db_session, budget, brokerage, "1000.00", TODAY)
    out.transfer_id, into.transfer_id = into.id, out.id
    await db_session.flush()
    return budget


async def _drill_total(db_session, budget, **kw) -> Decimal:
    rows, _, _ = await TransactionRepository(db_session).list_for_budget(
        budget.id,
        start_date=MONTH_START,
        end_date=TODAY,
        posted_only=True,
        cash_flow_only=True,
        **kw,
    )
    return abs(sum((r.amount for r in rows), Decimal("0")))


class TestExpensesDrillMatchesTheBar:
    async def test_without_the_class_filter_the_panel_overstates(self, db_session):
        """Pins the mechanism: the old behaviour is what the parameter fixes."""
        budget = await _world(db_session)
        unfiltered = await _drill_total(db_session, budget, scope="leaf", direction="outflow")
        assert unfiltered == Decimal("1800.00"), "every negative row, savings included"

    async def test_with_it_the_panel_matches_the_expenses_bar(self, db_session):
        budget = await _world(db_session)
        months = await ReportService(db_session).income_vs_expense(budget.id, months=1)

        drilled = await _drill_total(
            db_session,
            budget,
            scope="leaf",
            direction="outflow",
            activity_classes=["spending"],
        )

        assert drilled == months[-1]["expenses"] == Decimal("800.00")

    async def test_the_income_drill_matches_the_income_bar(self, db_session):
        budget = await _world(db_session)
        months = await ReportService(db_session).income_vs_expense(budget.id, months=1)

        drilled = await _drill_total(
            db_session,
            budget,
            scope="leaf",
            direction="inflow",
            activity_classes=["income"],
        )

        assert drilled == months[-1]["income"] == Decimal("5000.00")

    async def test_including_savings_matches_the_toggled_chart(self, db_session):
        budget = await _world(db_session)
        drilled = await _drill_total(
            db_session,
            budget,
            scope="leaf",
            direction="outflow",
            activity_classes=["spending", "savings", "debt_principal"],
        )
        assert drilled == Decimal("1800.00")

    async def test_no_classes_given_means_no_class_filter(self, db_session):
        """The parameter is opt-in; the register and other callers are
        unaffected by its introduction."""
        budget = await _world(db_session)
        a = await _drill_total(db_session, budget, scope="leaf", direction="outflow")
        b = await _drill_total(
            db_session, budget, scope="leaf", direction="outflow", activity_classes=None
        )
        assert a == b == Decimal("1800.00")


class TestTheSummaryAgreesWithTheRows:
    """`list_for_budget` returns a count and a total from a *second* query,
    and that one carries the activity-class joins too. Every test above sums
    the returned rows, so a fan-out in the aggregate would inflate the
    register's "N transactions, $X" line while the list beneath it stayed
    right — a wrong number that looks like a number.
    """

    async def _listing(self, db_session, budget, **kw):
        return await TransactionRepository(db_session).list_for_budget(
            budget.id,
            start_date=MONTH_START,
            end_date=TODAY,
            posted_only=True,
            cash_flow_only=True,
            **kw,
        )

    async def test_count_and_total_match_the_rows_under_a_class_filter(self, db_session):
        budget = await _world(db_session)
        rows, count, total = await self._listing(
            db_session,
            budget,
            scope="leaf",
            direction="outflow",
            activity_classes=["spending"],
        )
        assert count == len(rows) == 1
        assert abs(total) == abs(sum((r.amount for r in rows), Decimal("0")))
        assert abs(total) == Decimal("800.00")

    async def test_a_multi_class_filter_does_not_duplicate_a_transfer_leg(self, db_session):
        """The transfer leg is the row with the most to join against — a
        partner transaction, a counterpart account, and a payee. If any of
        those matched twice it would be counted twice here."""
        budget = await _world(db_session)
        rows, count, total = await self._listing(
            db_session,
            budget,
            scope="leaf",
            direction="outflow",
            activity_classes=["spending", "savings", "debt_principal"],
        )
        assert count == len(rows) == 2
        assert len({r.id for r in rows}) == len(rows), "a row came back twice"
        assert abs(total) == Decimal("1800.00")

    async def test_the_unfiltered_summary_is_unchanged_by_the_joins(self, db_session):
        """No class filter means no joins at all — the ordinary register must
        not have started paying for them, or changed."""
        budget = await _world(db_session)
        rows, count, total = await self._listing(
            db_session, budget, scope="leaf", direction="outflow"
        )
        assert count == len(rows) == 2
        assert abs(total) == Decimal("1800.00")


class TestThroughTheApi:
    async def test_activity_classes_reaches_the_query(self, api_client, db_session):
        budget = await _world(db_session, api_client.test_user)

        resp = await api_client.get(
            f"/api/v1/{budget.id}/transactions",
            params={
                "start_date": MONTH_START.isoformat(),
                "end_date": TODAY.isoformat(),
                "scope": "leaf",
                "direction": "outflow",
                "posted_only": "true",
                "cash_flow_only": "true",
                "activity_classes": "spending",
            },
        )

        assert resp.status_code == 200
        total = sum(abs(Decimal(t["amount"])) for t in resp.json()["transactions"])
        assert total == Decimal("800.00")

    async def test_a_malformed_id_is_a_client_error_not_a_fault(self, api_client, db_session):
        budget = await _world(db_session, api_client.test_user)

        resp = await api_client.get(
            f"/api/v1/{budget.id}/transactions",
            params={"category_ids": "not-a-uuid_also-not-one"},
        )

        assert resp.status_code == 400


class TestTheDayOfWeekDrillMatchesTheBar:
    """Day Patterns serves `counted_classes` so the panel a bar opens asks for
    the classes the bar counted. Nothing tested it: dropping the field from
    the service or the route validated against a `[]` default, the client's
    csv([]) then sent no class filter, and the Tuesday bar reading $800
    opened a panel listing $1,800 — every test still green.

    Through the API and with the client's own drill parameters
    (`drillDownParams` in api/transactions.ts), because the route is half of
    the path that forgot.
    """

    async def _bar_and_drill(self, api_client, budget, account_ids=None):
        scope = {"account_ids": ",".join(str(a) for a in account_ids)} if account_ids else {}
        window = {"start_date": MONTH_START.isoformat(), "end_date": TODAY.isoformat()}
        report = await api_client.get(
            f"/api/v1/{budget.id}/reports/day-patterns", params={**window, **scope}
        )
        assert report.status_code == 200, report.text
        body = report.json()
        dow = TODAY.weekday()
        bar = Decimal(str(body["days"][dow]["total"]))

        listing = await api_client.get(
            f"/api/v1/{budget.id}/transactions",
            params={
                **window,
                **scope,
                "scope": "leaf",
                "posted_only": "true",
                "cash_flow_only": "true",
                "direction": "outflow",
                "day_of_week": dow,
                "activity_classes": ",".join(body["counted_classes"]),
            },
        )
        assert listing.status_code == 200, listing.text
        return body["counted_classes"], bar, abs(Decimal(listing.json()["total_amount"]))

    async def test_the_panel_totals_the_bar(self, api_client, db_session):
        budget = await _world(db_session, api_client.test_user)
        await db_session.commit()

        classes, bar, drilled = await self._bar_and_drill(api_client, budget)

        assert classes == ["spending"]
        # $1,800 without the classes: the $1,000 brokerage transfer is savings.
        assert bar == drilled == Decimal("800.00")

    async def test_an_account_selection_widens_both(self, api_client, db_session):
        """A tracked account's outflows classify investment_return, so the
        bar widens for an explicit selection — and the panel must ask for
        the widened set, or it lists nothing under a populated bar."""
        budget = await _world(db_session, api_client.test_user)
        brokerage = next(a for a in await _accounts(db_session, budget) if not a.on_budget)
        await create_transaction(db_session, budget, brokerage, "-20.00", TODAY)
        await db_session.commit()

        classes, bar, drilled = await self._bar_and_drill(
            api_client, budget, account_ids=[brokerage.id]
        )

        assert classes == ["debt_interest", "investment_return", "spending"]
        assert bar == drilled == Decimal("20.00")


class TestAnIncomeSourceOpensItsOwnRows:
    async def test_the_list_totals_the_sources_line(self, api_client, db_session):
        """A clawback comes off the payee's line, so its list must hold it;
        and a purchase from the same payee is not income."""
        budget = await _world(db_session, api_client.test_user)
        checking = next(a for a in await _accounts(db_session, budget) if a.name == "Checking")
        rta = (
            await db_session.execute(
                select(Category).where(
                    Category.budget_id == budget.id, Category.name == "Ready to Assign"
                )
            )
        ).scalar_one()
        groceries = (
            await db_session.execute(
                select(Category).where(
                    Category.budget_id == budget.id, Category.name == "Groceries"
                )
            )
        ).scalar_one()
        pay = await create_payee(db_session, budget, "Northwind Payserv")
        # The report counts complete months, so last month.
        day = MONTH_START - timedelta(days=1)
        for amount, category in (("2000.00", rta), ("-150.00", rta), ("-30.00", groceries)):
            await create_transaction(
                db_session, budget, checking, amount, day, category=category, payee=pay
            )
        await db_session.commit()

        window = {"start_date": day.replace(day=1).isoformat(), "end_date": day.isoformat()}
        report = await income_by_source(db_session, budget.id, 1)
        line = next(s for s in report["sources"] if s["payee_id"] == pay.id)
        listing = await api_client.get(
            f"/api/v1/{budget.id}/transactions",
            params={
                **window,
                "scope": "leaf",
                "posted_only": "true",
                "cash_flow_only": "true",
                "activity_classes": "income",
                "payee_ids": str(pay.id),
            },
        )
        assert listing.status_code == 200, listing.text
        drilled = Decimal(str(listing.json()["total_amount"]))
        assert line["total"] == drilled == Decimal("1850.00")


async def _accounts(db_session, budget):
    q = select(Account).where(Account.budget_id == budget.id)
    return (await db_session.execute(q)).scalars().all()
