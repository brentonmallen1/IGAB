"""What the sample budget actually demonstrates on the reports that read tags.

The generator's other suites check entity counts and the money's shape. This
checks the thing a demo exists for: that opening the app on sample data shows
these reports doing something.

It has caught the failure mode it was written for. Nothing in the sample
carried the `Essential` tag, so five surfaces — the Essentials report, Cost of
Living, the Overview's essentials card, the Guide's emergency-fund target and
the Emergency Fund report — all rendered their "nothing is tagged yet" empty
state on a budget built to show the app off.
"""

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from igab.db.models import Category, Payee
from igab.domain.dates import add_months, month_end
from igab.domain.payee_names import STARTING_BALANCE_PAYEE
from igab.repositories.account_repo import AccountRepository
from igab.repositories.budget_filter_repo import BudgetFilterRepository
from igab.repositories.category_repo import (
    BudgetAssignmentRepository,
    CategoryGroupRepository,
    CategoryRepository,
)
from igab.repositories.liability_repo import LiabilityRepository
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.reconciliation_repo import ReconciliationRepository
from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
from igab.repositories.tag_repo import TagRepository, seed_system_tags
from igab.repositories.target_repo import TargetRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.sample_budget.data import CAT_HOME_MAINT
from igab.sample_budget.generator import SampleBudgetGenerator
from igab.services.dispensable import dispensable
from igab.services.emergency_coverage import EmergencyCoverageService
from igab.services.essentials import essentials_summary
from igab.services.report_basics import cost_of_living, discretionary
from igab.services.report_favorites import ReportFavoritesService
from igab.services.report_service import ReportService

from .factories import create_budget, create_user

#: Today, not a fixed date. The essentials family windows on the rolling last
#: 90 days (`ESSENTIALS_WINDOW_DAYS`) while the generator's anchor decides when
#: the data ENDS — so a past anchor leaves the window half outside the data and
#: every figure here reads low for a reason that has nothing to do with the
#: sample. Demo-ready "today" is the promise being checked, the same one
#: `test_endpoint_result_is_demo_ready_today` makes.
ANCHOR = date.today()


async def _generate(session, budget, tier: str):
    await seed_system_tags(session, budget.id)
    generator = SampleBudgetGenerator(
        session,
        budget.id,
        account_repo=AccountRepository(session),
        category_group_repo=CategoryGroupRepository(session),
        category_repo=CategoryRepository(session),
        payee_repo=PayeeRepository(session),
        transaction_repo=TransactionRepository(session),
        assignment_repo=BudgetAssignmentRepository(session),
        tag_repo=TagRepository(session),
        target_repo=TargetRepository(session),
        scheduled_repo=ScheduledTransactionRepository(session),
        reconciliation_repo=ReconciliationRepository(session),
        liability_repo=LiabilityRepository(session),
        tier=tier,
    )
    return await generator.generate(anchor=ANCHOR)


async def _category_id(db_session, budget, name: str) -> str:
    """A sample category's id as the reports serve it, by its exact name."""
    rows = (
        await db_session.execute(
            select(Category.id).where(Category.budget_id == budget.id, Category.name == name)
        )
    ).all()
    assert len(rows) == 1, f"the sample has {len(rows)} categories named {name!r}"
    return str(rows[0][0])


async def _tier_category_ids(db_session, budget) -> tuple[set[str], set[str]]:
    """(wide, lean): the category ids Cost of Living's groups and the
    Essentials table carry over the same twelve months."""
    report = await cost_of_living(db_session, budget.id, months=12)
    lean = await essentials_summary(db_session, budget.id, 12)
    wide_ids = {cid for g in report["groups"] for cid in g["category_ids"]}
    lean_ids = {str(c["category_id"]) for c in lean["categories"]}
    return wide_ids, lean_ids


async def _world(db_session, tier: str = "starter"):
    user = await create_user(db_session)
    budget = await create_budget(db_session, user)
    result = await _generate(db_session, budget, tier)
    return budget, result


async def test_the_essentials_family_has_something_to_say(db_session):
    """One tag, five readers. `tagged` False is the empty state on all of
    them, and it was False on both tiers."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        report = await essentials_summary(db_session, budget.id, 12)

        assert report["tagged"] is True, tier
        assert report["essentials"].monthly > Decimal("1000"), tier
        assert len(report["categories"]) >= 5, tier
        assert all(m["total"] > 0 for m in report["monthly_series"]), tier


async def test_nothing_is_tagged_essential_and_then_not_counted(db_session):
    """Nothing the sample tags Essential may fall outside the counted classes,
    or the demo ships a permanent "tagged and still not counted" note.

    This used to hold by avoidance: `Long-term expense` classified a row as
    SAVINGS while the essentials family counts SPENDING and DEBT_PRINCIPAL, so
    the two tags were mutually exclusive in effect and the sample carried them
    on different categories. The tag no longer overrides classification, so
    Car Insurance and Property Tax now carry BOTH — and this still passes,
    which is the point: the note is empty because the money is counted, not
    because the combination was dodged."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        report = await essentials_summary(db_session, budget.id, 12)
        assert report["class_excluded"] == [], tier


async def test_the_full_tier_counts_its_mortgage_as_a_cost_of_living(db_session):
    """The case Cost of Living was changed for. A mortgage is the largest
    thing a household cannot cut and its rows classify as DEBT_PRINCIPAL, so
    before `COST_OF_LIVING_CLASSES` it counted for nothing."""
    budget, _ = await _world(db_session, "full")
    report = await essentials_summary(db_session, budget.id, 12)

    names = {c["name"] for c in report["categories"]}
    assert any("Mortgage" in n for n in names)
    # The mortgage alone is $2,444/mo, so a report that dropped it would come
    # in under half of this.
    assert report["essentials"].monthly > Decimal("4000")


async def test_the_dispensable_report_has_small_things_adding_up(db_session):
    """Four envelopes carry the tag, so the report opens on figures, a
    previous window to set them against, and its payees and purchases — not
    its empty state."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        first = add_months(ANCHOR.replace(day=1), -1)
        report = await dispensable(db_session, budget.id, first, month_end(first), ANCHOR)

        assert report["tagged_category_count"] == 4, tier
        assert report["current"]["total"] > 0, tier
        assert report["previous"] is not None and report["previous"]["total"] > 0, tier
        assert report["assigned"] > 0, tier
        assert len(report["payees"]) > 1, tier
        assert report["purchases"], tier


async def test_the_emergency_fund_report_draws_a_real_line(db_session):
    """Detection finds the envelope, the essentials give it a denominator, and
    the assignments give it a history — all three, or the report is an empty
    state with a link to the Guide."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        report = await EmergencyCoverageService(db_session).coverage(budget.id, months=12)

        assert report["fund"].total is not None, tier
        assert report["covered"].months is not None, tier
        assert len(report["series"]) == 12, tier
        assert all(p["coverage_months"] is not None for p in report["series"]), tier

        # The fund grows across the window — a flat line demonstrates nothing.
        assert report["series"][-1]["fund_balance"] > report["series"][0]["fund_balance"], tier


async def test_the_fund_is_short_of_the_band_so_the_report_has_a_gap_to_show(db_session):
    """A demo where everything is already funded teaches nothing. The sweep
    used to land here, which put the full tier's fund at $43,270 against its
    own $10,000 target — four times its goal, which reads as a bug in the
    generator rather than as a household."""
    budget, _ = await _world(db_session, "full")
    report = await EmergencyCoverageService(db_session).coverage(budget.id, months=12)

    low, _high = report["target_range"]
    assert report["covered"].months < low
    assert report["fund"].total < report["target_low"]


async def test_the_budget_bar_and_the_reports_scope_have_saved_filters(db_session):
    """Tag-based, so the reports' scope control can resolve one through the
    same `effective_category_ids` the budget page uses."""
    budget, result = await _world(db_session, "full")

    repo = BudgetFilterRepository(db_session)
    filters = await repo.get_all(budget.id)
    assert result.filters == len(filters) >= 3
    assert [f.name for f in filters][:1] == ["Essentials"], "sort_order is the demo's order"

    effective = await repo.effective_category_ids(filters)
    for saved in filters:
        assert effective.get(saved.id), f"{saved.name} resolves to no categories"


async def test_the_reports_nav_opens_with_a_favorites_row(db_session):
    """The Favorites entry appears only once something is starred, so an
    unstarred sample shows no sign the feature is there."""
    budget, result = await _world(db_session, "starter")

    starred = await ReportFavoritesService(db_session).favorites(budget.id)
    assert result.starred_reports == len(starred) >= 2
    assert "emergency-fund" in starred


async def test_the_demo_actually_shows_a_gap(db_session):
    """A demo whose two necessity tiers are identical demonstrates the product
    value not at all — and until the tiers existed they were identical by
    construction, because Cost of Living was the Essentials table rolled up by
    group.

    So the sample has to earn a non-zero gap, and name what is in it:

    - Streaming is tagged Cost of living, not Essential — the poster child.
    - Home Maintenance is a sinking fund a household defers in an emergency.
    - Car Payment carries NO tag at all and enters by activity class, which is
      the half of the tier that needs no tagging.
    """
    budget, _ = await _world(db_session, "full")
    report = await cost_of_living(db_session, budget.id, months=12)

    # A gap the page can compose: the wide tier reaches past the lean one.
    # (`necessityView.nonEssentialSpend` subtracts them, and floors at zero —
    # so "wide > lean" is the demo's requirement, said as itself.)
    assert report["avg_monthly_cost_of_living"] > report["avg_monthly_essentials"]

    # The gap is nameable, not just non-zero: the wide tier must reach groups
    # the lean one does not.
    wide_groups = {g["group_name"] for g in report["groups"]}
    lean = await essentials_summary(db_session, budget.id, 12)
    lean_groups = {c["group_name"] for c in lean["categories"]}
    assert wide_groups - lean_groups, (
        f"every group in the wide tier is also in the lean one: {sorted(wide_groups)}"
    )

    # And by name, for the tag arm: the group difference alone is {Debt},
    # which the class arm supplies, so it passed with Cost of living tags
    # dropped from the tier entirely.
    wide_ids, lean_ids = await _tier_category_ids(db_session, budget)
    for name in ("Streaming", CAT_HOME_MAINT):
        cid = await _category_id(db_session, budget, name)
        assert cid in wide_ids and cid not in lean_ids, name


async def test_the_discretionary_tab_has_something_to_show(db_session):
    """The complement of the demo above: what the household CHOSE to spend.
    The sample tags its bills and leaves Dining Out, Coffee and Shopping
    alone, so the tab opens on a figure rather than its "tag something"
    empty state — and on untagged envelopes only."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        report = await discretionary(ReportService(db_session), budget.id, 12)

        assert report["tagged"] is True, tier
        assert report["total"] > Decimal("1000"), tier
        assert report["total"] < report["spending_total"], tier
        lines = {c["category_name"] for g in report["groups"] for c in g["categories"]}
        assert {"Dining Out", "Coffee", "Shopping"} <= lines, tier
        # Tagged Essential or Cost of living: counted on the other tab.
        assert not lines & {"Rent", "Groceries", "Streaming", CAT_HOME_MAINT}, tier


async def test_the_discretionary_uncategorized_line_holds_no_starting_balance(db_session):
    """The card scenarios link cards owing money, under the Starting Balance
    payee and uncategorized — debt no envelope paid for. Classed SPENDING,
    those openings were most of the tab's Uncategorized line: $11,100 of the
    full sample's $12,000, and all $3,420 of the starter's, a "chosen" spend
    nobody chose. They are OPENING_BALANCE now, so the line holds only real
    uncategorized spending, and it totals the rows its drill opens."""
    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        report = await discretionary(ReportService(db_session), budget.id, 12)
        starting = (
            await db_session.execute(
                select(Payee.id).where(
                    Payee.budget_id == budget.id, Payee.name == STARTING_BALANCE_PAYEE
                )
            )
        ).scalar_one()
        rows, _, total = await TransactionRepository(db_session).list_for_budget(
            budget.id,
            start_date=report["window_start"],
            end_date=report["window_end"],
            scope="leaf",
            posted_only=True,
            cash_flow_only=True,
            discretionary=True,
            no_category=True,
            limit=1000,
        )
        assert starting not in {r.payee_id for r in rows}, tier
        line = next(
            (g["total"] for g in report["groups"] if g["group_name"] == "Uncategorized"),
            Decimal("0"),
        )
        assert line == -total, tier


async def test_the_debt_half_of_the_tier_needs_no_tag(db_session):
    """`Car Payment` is deliberately untagged in the sample. Its rows classify
    DEBT_PRINCIPAL, so it reaches Cost of Living by class — which is what makes
    the figure truthful for a household that has tagged nothing yet, and what
    "any debt payments" means when no tag can express it.
    """
    budget, _ = await _world(db_session, "full")
    wide_ids, lean_ids = await _tier_category_ids(db_session, budget)

    # Car Payment by id, not "some category is missing from the lean table":
    # Streaming and Home Maintenance (in by tag) satisfied that, so it passed
    # with the class arm removed.
    car = await _category_id(db_session, budget, "Car Payment")
    assert car in wide_ids, "the untagged car payment did not reach Cost of Living"
    assert car not in lean_ids


async def test_the_sample_demos_both_savings_modes_and_a_marked_account(db_session):
    """Every way money is set aside, on both tiers:

    - Emergency Fund is tagged Emergency fund only and reads kept here; the
      fund is that envelope plus Harborstone Reserve, the marked account it
      feeds $100 a month.
    - General Savings is kept here and feeds Cascade Point HYSA, which counts
      as savings and is not the fund.
    - Investing is sent out: on the way to savings, not Saved.
    - Vacation is a sinking fund, never savings.
    """
    from igab.repositories.category_filters import SAVINGS_ROLE
    from igab.services.emergency_fund import emergency_fund
    from igab.services.savings_report import savings_report

    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        roles = dict(
            (
                await db_session.execute(
                    select(Category.name, SAVINGS_ROLE).where(
                        Category.budget_id == budget.id,
                        Category.name.in_(
                            ["Emergency Fund", "General Savings", "Investing", "Vacation"]
                        ),
                    )
                )
            ).all()
        )
        assert roles == {
            "Emergency Fund": "kept_here",
            "General Savings": "kept_here",
            "Investing": "sent_out",
            "Vacation": "none",
        }, tier

        fund = await emergency_fund(db_session, budget.id)
        assert [p.name for p in fund.categories] == ["Emergency Fund"], tier
        assert [p.name for p in fund.accounts] == ["Harborstone Reserve"], tier
        assert fund.accounts[0].balance > 0, tier

        report = await savings_report(db_session, budget.id, months=12)
        saved = {e["category_name"] for e in report["saved"]["envelopes"]}
        assert saved == {"Emergency Fund", "General Savings"}, tier
        accounts = {a["name"] for a in report["saved"]["accounts"]}
        assert {"Harborstone Reserve", "Cascade Point HYSA"} <= accounts, tier
        assert "Investing" in {e["category_name"] for e in report["on_the_way"]["envelopes"]}
        assert "Vacation" in {e["category_name"] for e in report["sinking_funds"]["envelopes"]}


async def test_the_reserve_transfer_moves_nothing_in_the_fund(db_session):
    """The Emergency Fund envelope sends $100 a month to Harborstone Reserve,
    and the fund counts both: its total is every dollar ever assigned to the
    envelope, exactly as it was when the envelope kept all of it."""
    from sqlalchemy import func

    from igab.db.models import BudgetAssignment
    from igab.services.emergency_fund import emergency_fund

    for tier in ("starter", "full"):
        budget, _ = await _world(db_session, tier)
        fund = await emergency_fund(db_session, budget.id)
        assigned = (
            await db_session.execute(
                select(func.sum(BudgetAssignment.assigned)).where(
                    BudgetAssignment.category_id == fund.categories[0].id
                )
            )
        ).scalar_one()
        assert fund.total == assigned, tier
