"""What a transaction row *means* in money terms, as one SQL expression.

Every report that talks about spending, income or saving has to agree on this,
so it lives in one place and is derived rather than stored: a stored column
would need a backfill and would go stale the moment a category is retagged or
an account changes type.

The classes form a **total partition** — every posted leaf row falls into
exactly one, and the classes sum back to the account delta. That property is
asserted in tests/integration/invariants.py, and it is the point: the
`CASH_FLOW_ROW` bug happened because "not cash flow" was a leftover bucket
rather than a named class, so rows could fall through it unnoticed.

Scope note: a row's class is read from its category, which lives on split
*children*. Apply this to LEAF queries. A split parent has no category and can
legitimately mix classes across its legs (groceries and a savings transfer in
one bank row), so ACTIVITY_CLASS on a parent row is a fall-through, not an
answer. Where one parent row is shown with a class — the Timeline, the
transaction editor's "Counts as" line — its class is rolled up from its legs by
`split_leg_classes` and `rolled_up_classes` below. PARENT_ROW aggregates do not
use the roll-up: a sum splits per class by reading the legs themselves.

The rules are ordered and first-match-wins, so each one also carries a stable
`ActivityReason`. That is what lets the UI answer "why is this savings?" with
"transfer to an off-budget asset account" instead of asking the user to trust
an opaque reclassification.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum
from typing import Any

from sqlalchemy import Boolean, Select, and_, case, func, literal, not_, or_, select
from sqlalchemy.orm import aliased
from sqlalchemy.sql import visitors
from sqlalchemy.sql.elements import ColumnElement

from igab.db.models import (
    Account,
    Payee,
    Transaction,
)
from igab.domain.payee_names import STARTING_BALANCE_PAYEE
from igab.domain.tag_implication import (
    COST_OF_LIVING_KEY,
    DISPENSABLE_KEY,
    ESSENTIAL_KEY,
    keys_counting_as,
)
from igab.repositories.category_filters import (
    IN_SYSTEM_GROUP,
    SAVINGS_CATEGORY_KEYS,
    SAVINGS_KEY,
    SAVINGS_SENT_OUT,
    SAVINGS_SENT_OUT_MODE,
)
from igab.repositories.txn_filters import (
    AFTER_BUDGET_START,
    CASH_FLOW_ROW,
    CLASS_TOTAL_ROW,
    COUNTERPART_ACCOUNT_ID,
    COUNTERPART_OFF_BUDGET,
    LEAF,
    NOT_DELETED,
    POSTED,
    STARTING_BALANCE_ROW,
    TRANSFER_LEG,
    category_tagged,
    dated_from_budget_start,
    row_category,
)


class ActivityClass(StrEnum):
    """What a row does to the budget. Ordered roughly money-in to money-out."""

    INCOME = "income"
    SPENDING = "spending"
    SAVINGS = "savings"
    DEBT_PRINCIPAL = "debt_principal"
    #: Money moved between two accounts we track. Neutral: never income or
    #: expense. Named rather than filtered out, so the partition stays total.
    #: Also the card's side of a payment whose checking side was never linked
    #: (rule 10): the same money, one leg short.
    TRANSFER_INTERNAL = "transfer_internal"
    #: Growth (or loss) inside a tracked asset — dividends, market movement,
    #: employer contributions. Emphatically NOT saving: counting market growth
    #: as saving would make a savings rate meaningless.
    INVESTMENT_RETURN = "investment_return"
    #: Interest and fees accruing on a tracked debt. Distinct from
    #: DEBT_PRINCIPAL: interest is a real cost, principal is net-worth neutral.
    DEBT_INTEREST = "debt_interest"
    #: An account's starting balance: a row under the Starting Balance payee
    #: (`txn_filters.STARTING_BALANCE_ROW`), which the first sync, a YNAB
    #: import and the sample budget all write — and the unfiled history from
    #: before an account's `budget_start_date`, the rest of the position it
    #: arrived with (rule 4). Never income and never spending — it is where
    #: counting begins, not money the budget moved — so no report family
    #: counts it. The budget's own arithmetic never reads a class: Ready to
    #: Assign, envelopes and card set-asides see the rows exactly as they
    #: always did.
    OPENING_BALANCE = "opening_balance"


class ActivityReason(StrEnum):
    """Which rule decided the class. User-facing — keep these stable."""

    STARTING_BALANCE = "starting_balance"
    TAGGED_SAVINGS = "tagged_savings"
    TAGGED_DEBT = "tagged_debt"
    BEFORE_BUDGET_START = "before_budget_start"
    TRANSFER_TO_TRACKED_ASSET = "transfer_to_tracked_asset"
    TRANSFER_TO_TRACKED_DEBT = "transfer_to_tracked_debt"
    INTERNAL_TRANSFER = "internal_transfer"
    TRACKED_ASSET_ACTIVITY = "tracked_asset_activity"
    TRACKED_DEBT_ACTIVITY = "tracked_debt_activity"
    UNFILED_CARD_CREDIT = "unfiled_card_credit"
    UNCATEGORIZED_INFLOW = "uncategorized_inflow"
    DEFAULT_SPENDING = "default_spending"


#: Human-readable copy for each reason, shown wherever a row's class is
#: explained. Kept next to the rules so the two cannot drift apart.
REASON_TEXT: dict[ActivityReason, str] = {
    ActivityReason.STARTING_BALANCE: (
        "it is the account's starting balance — where its counting begins, not money that "
        "came in or went out"
    ),
    ActivityReason.TAGGED_SAVINGS: "its category counts money as saved when it leaves the budget",
    ActivityReason.TAGGED_DEBT: "its category is tagged as debt principal",
    ActivityReason.BEFORE_BUDGET_START: (
        "it is from before its account's budget start date and has no category — part of the "
        "balance the account arrived with, not money this budget moved; give it a category to "
        "count it"
    ),
    ActivityReason.TRANSFER_TO_TRACKED_ASSET: (
        "it moves money to a tracked account you marked as savings, so it builds savings "
        "rather than spending it"
    ),
    ActivityReason.TRANSFER_TO_TRACKED_DEBT: (
        "it pays down a tracked debt, which changes what you owe rather than what you spend"
    ),
    ActivityReason.INTERNAL_TRANSFER: "it moves money between two of your own accounts",
    ActivityReason.TRACKED_ASSET_ACTIVITY: (
        "it happened inside a tracked account — growth or loss, not money you budgeted"
    ),
    ActivityReason.TRACKED_DEBT_ACTIVITY: (
        "it happened inside a tracked debt — interest or fees, not money you budgeted"
    ),
    ActivityReason.UNFILED_CARD_CREDIT: (
        "it is money arriving on a credit card with no category, which lowers what you owe "
        "rather than earning anything — most likely a payment not linked to its checking side, "
        "or a refund not yet filed"
    ),
    ActivityReason.UNCATEGORIZED_INFLOW: "it is money arriving with no category, ready to assign",
    ActivityReason.DEFAULT_SPENDING: "it is ordinary spending from a budget account",
}

#: The same reasons as a short noun phrase, for a list that names each row's
#: reason beside an amount — the savings-rate dialog's contributors. The
#: clauses above complete "counts this way because …" and read badly as a
#: label; these read as one. Kept beside them, and
#: `test_savings_contributors.py` holds both to every member of the enum.
REASON_LABEL: dict[ActivityReason, str] = {
    ActivityReason.STARTING_BALANCE: "starting balance",
    ActivityReason.TAGGED_SAVINGS: "left the budget from a Savings category",
    ActivityReason.TAGGED_DEBT: "category tagged Debt principal",
    ActivityReason.BEFORE_BUDGET_START: "from before the account's budget start",
    ActivityReason.TRANSFER_TO_TRACKED_ASSET: "transfer to a tracked account",
    ActivityReason.TRANSFER_TO_TRACKED_DEBT: "payment to a tracked debt",
    ActivityReason.INTERNAL_TRANSFER: "move between your own accounts",
    ActivityReason.TRACKED_ASSET_ACTIVITY: "activity inside a tracked account",
    ActivityReason.TRACKED_DEBT_ACTIVITY: "activity inside a tracked debt",
    ActivityReason.UNFILED_CARD_CREDIT: "card credit not linked or filed",
    ActivityReason.UNCATEGORIZED_INFLOW: "income",
    ActivityReason.DEFAULT_SPENDING: "spending",
}

#: Short label for each class, for anywhere a class is shown to a person.
CLASS_LABEL: dict[ActivityClass, str] = {
    ActivityClass.INCOME: "Income",
    ActivityClass.SPENDING: "Spending",
    ActivityClass.SAVINGS: "Savings",
    ActivityClass.DEBT_PRINCIPAL: "Debt payment",
    ActivityClass.TRANSFER_INTERNAL: "Transfer",
    ActivityClass.INVESTMENT_RETURN: "Investment change",
    ActivityClass.DEBT_INTEREST: "Interest & fees",
    ActivityClass.OPENING_BALANCE: "Starting balance",
}

_LIABILITY = "liability"


def _account_field(account_id, column):
    return select(column).where(Account.id == account_id).correlate(Transaction).scalar_subquery()


_own_on_budget = _account_field(Transaction.account_id, Account.on_budget)

#: The row's own account always resolves — `account_id` is NOT NULL behind an
#: FK — and `classification` is NOT NULL since b8c3e5a71f42, so this is plainly
#: two-valued. It used to be coalesced against pre-registry rows; that state no
#: longer exists.
_own_is_liability = _account_field(Transaction.account_id, Account.classification) == _LIABILITY

#: The counterpart is read through a subquery that yields NULL when nothing
#: resolves, whatever constraint the column carries — and an uncoalesced
#: comparison would then be UNKNOWN, declining BOTH the asset arm and the
#: liability arm below and dropping a transfer to the spending default.
#:
#: Two things currently make that unreachable, and neither is local to this
#: file: `transfer_id` is an FK with ondelete=SET NULL, so a hard-deleted
#: partner unlinks the leg rather than leaving it dangling; and the arms are
#: guarded by `_TRACKED_COUNTERPART`, which is false when nothing resolves.
#: The coalesce is kept because that is a four-step argument across three
#: modules, and it costs nothing to make the expression two-valued by
#: construction instead. `test_activity_class_matrix.py` pins the FK half.
_counterpart_is_liability = (
    func.coalesce(_account_field(COUNTERPART_ACCOUNT_ID, Account.classification), "asset")
    == _LIABILITY
)

#: Whether the counterpart account counts as savings. Coalesced to true for the
#: same three-valued reason as `_counterpart_is_liability`: an unresolvable
#: counterpart must not flip rule 7's carve-out (below) on by reading UNKNOWN.
_counterpart_counts_as_savings = func.coalesce(
    _account_field(COUNTERPART_ACCOUNT_ID, Account.counts_as_savings), True
)


# The category-tag predicate lives in txn_filters (category_tagged) — the
# essentials report needs the same shape, and one SQL spelling is the rule.
_tagged = category_tagged


#: Inflow categories (YNAB's "Ready to Assign"). A categorized inflow to an
#: ordinary category is a refund, which nets against that category's spending —
#: calling it income would double-count it and inflate a savings rate's
#: denominator.
#:
#: The rule itself lives in `category_filters.IN_SYSTEM_GROUP` and is lifted
#: onto the row by `txn_filters.row_category` — the same lift the reserve
#: identity's unbudgeted-credit term uses. It was spelled out here as a second
#: `category_id IN (...)` subquery, which also needed its own NULL guard; the
#: EXISTS form is two-valued and does not.
_IN_SYSTEM_GROUP = row_category(IN_SYSTEM_GROUP)

_CATEGORIZED = Transaction.category_id.isnot(None)
_TRACKED_COUNTERPART = COUNTERPART_OFF_BUDGET


@dataclass(frozen=True)
class TagInput:
    """What a tag input reads: a system tag, and for a savings input the mode
    the category must count its savings in."""

    tag_key: str
    #: None for a tag with no mode.
    savings_mode: str | None
    #: Every system tag that sets this input — `tag_key` and the tags that
    #: imply it (Emergency fund implies Savings). The constant the predicate
    #: itself reads, so the Guide can say which tags a rule covers.
    tag_keys: tuple[str, ...]


#: Which tag (and mode) each tag input reads. `rule_ladder` and the Guide's
#: explorer read this, so an input and what it means are paired exactly once.
#:
#: `savings_sent_out` is a Savings category — tagged Savings or Emergency fund —
#: whose savings count when money is sent out of it. A category that keeps its
#: savings (`kept_here`) is not this input: its rows class by where the money
#: went, like any envelope's.
TAG_INPUTS: dict[str, TagInput] = {
    "savings_sent_out": TagInput(SAVINGS_KEY, SAVINGS_SENT_OUT_MODE, SAVINGS_CATEGORY_KEYS),
    "tagged_debt": TagInput("debt_principal", None, ("debt_principal",)),
}

#: The facts both implementations read off the row itself. One dict, splatted
#: into both `_Inputs` below, so the two cannot come to read them differently.
#:
#: `savings_sent_out` is `category_filters.SAVINGS_SENT_OUT` lifted onto the row
#: by `row_category`, the lift `_IN_SYSTEM_GROUP` uses: the mode and the
#: Emergency fund default are decided there, once, for the served
#: `savings_role` and for this rule alike.
_ROW_FACTS: dict[str, Any] = {
    "categorized": _CATEGORIZED,
    "savings_sent_out": row_category(SAVINGS_SENT_OUT),
    "tagged_debt": _tagged(TAG_INPUTS["tagged_debt"].tag_key),
    "in_system_group": _IN_SYSTEM_GROUP,
    "amount_positive": Transaction.amount > 0,
}


@dataclass(frozen=True)
class _Inputs:
    """Where the rules read the columns they cannot get from `transactions`.

    The rules below are written once against this, so the two ways of reaching
    those columns — correlated subqueries and LEFT JOINs — cannot drift into
    disagreeing about *what* the rules are. All a differential test then has to
    prove is that the two ways of reading a column agree, which is a far
    smaller claim than "these two rule sets behave identically".
    """

    # `Any` because the two implementations supply genuinely different types
    # for the same thing — a mapped column attribute on one side, a built SQL
    # expression on the other — and they share no common supertype narrower
    # than this. What matters is that both answer the boolean operators the
    # rules apply to them, which the differential test verifies for real.
    own_on_budget: Any
    own_is_liability: Any
    counterpart_is_liability: Any
    tracked_counterpart: Any
    counterpart_counts_as_savings: Any
    transfer_leg: Any
    #: The row's payee is the Starting Balance payee. An input rather than a
    #: row fact because the joined rules read the payee they already join for
    #: `transfer_leg`, where the oracle asks `STARTING_BALANCE_ROW`'s EXISTS —
    #: the harness holds the two readings to each other.
    starting_balance: Any
    #: The row is dated before its own account's `budget_start_date`. An input
    #: for the same reason: the joined rules read the account row they already
    #: join, where the oracle asks `txn_filters.AFTER_BUDGET_START`'s EXISTS.
    #: Both read the one comparison, `txn_filters.dated_from_budget_start`.
    before_budget_start: Any
    # The row's own facts. The shipped and oracle rules both read them straight
    # off `transactions`, so both instances pass the same expressions; they are
    # inputs rather than inline so `literal_inputs` can ask the rules about a
    # row that does not exist (see there).
    categorized: Any
    savings_sent_out: Any
    tagged_debt: Any
    in_system_group: Any
    amount_positive: Any


Rule = tuple[ColumnElement[bool], ActivityClass, ActivityReason]


def _rules(c: _Inputs) -> list[Rule]:
    """(condition, class, reason) in priority order. A starting balance comes
    first, because it says no money moved at all; then tags, so a user's
    explicit statement about money that did move beats an inferred one; then
    the rest of an account's opening position, ahead of every inference about
    where money went."""
    return [
        # Rule 1, ahead of the tags: a starting balance is not an inference
        # about what money did but the statement that none moved — the row is
        # where the account's counting begins. A tag says what money leaving an
        # envelope means, and an opening left nothing. After the tags, one
        # filed to a Savings envelope would read as savings drawn back out,
        # and one filed to a Debt principal envelope as this month's debt
        # payment.
        #
        # Ahead of the tracked-account rules too, which is where it earns its
        # keep off budget: rule 9 called a tracked loan's whole opening
        # principal "interest & fees", and rule 8 called a brokerage's opening
        # value investment growth.
        #
        # Never a transfer leg. A starting balance someone later linked to the
        # move that funded it IS that move, and the transfer rules say what it
        # is. Guarded here rather than left to order, so this rule is disjoint
        # from every transfer rule wherever either sits.
        #
        # The Starting Balance name only — `txn_filters.STARTING_BALANCE_ROW`
        # says why a reconciliation adjustment keeps the class its shape gives.
        (
            and_(c.starting_balance, ~c.transfer_leg),
            ActivityClass.OPENING_BALANCE,
            ActivityReason.STARTING_BALANCE,
        ),
        # `savings` only. `long_term_expense` used to ride along here, and it
        # inverted the sign of the one event in a sinking fund that is
        # unambiguously a cost.
        #
        # A sinking fund's monthly set-aside is a BudgetAssignment — a budget
        # row, not a transaction — so there is nothing for a classifier to
        # protect from being counted as spending. The only transaction the
        # envelope ever sees is the payout: the property-tax bill, the annual
        # insurance premium. Tagging that SAVINGS said the household saved
        # $2,340 in the month it paid its property tax, kept the bill out of
        # every spending report, out of Cost of Living and out of the
        # emergency-fund target, and left Budget vs Actual and Cumulative
        # Variance counting the envelope's assignments but not its spending —
        # a permanent phantom underspend (`test_report_envelope_rules.py`,
        # `TestASinkingFundsBillIsPlannedSpend`).
        #
        # Nothing is lost by dropping it. A transfer from the envelope to a
        # tracked asset account marked `counts_as_savings` still classes SAVINGS
        # by rule 5 below, which asks where the money went rather than what the
        # category is called.
        # The Savings report is unaffected: it reads the tag and the
        # assignment rows, never the class.
        #
        # `savings` stays, because that behaviour was asked for directly — see
        # `ReportService.savings_rate`. Tagging an envelope Savings means its
        # outflows count as saving even with no transfer, which is a different
        # claim from "this envelope holds money for a known future bill".
        #
        # Only a Savings category that counts its savings when they are SENT
        # OUT — the default for the Savings tag, so no existing figure moved.
        # A kept-here category's balance is its savings: its outflows fall
        # through to the rules below, so a car repair paid from it is spending
        # and a move to a tracked savings account is SAVINGS by rule 5.
        (c.savings_sent_out, ActivityClass.SAVINGS, ActivityReason.TAGGED_SAVINGS),
        (c.tagged_debt, ActivityClass.DEBT_PRINCIPAL, ActivityReason.TAGGED_DEBT),
        # Rule 4: a row from before its account joined the budget that nobody
        # filed. It is the rest of the position the account arrived with —
        # what rule 1 says in one row, spread over the history the bank handed
        # over — so no report counts it. A card linked with three months of
        # history counted every swipe in them as spending while the checking
        # side's payments, filed to the bills they paid, counted the same
        # money again; and the card's side of each payment, a credit with no
        # category, read as income, the card's own name among the top income
        # sources.
        #
        # Uncategorized only, and that is the whole escape hatch. The sync
        # leaves these rows unfiled on purpose and `NEEDS_CATEGORY` stops
        # asking about them (`txn_filters.AFTER_BUDGET_START`, the same
        # comparison), so a row someone filed by hand is one they chose to
        # count: it falls through to the rules below and counts as its
        # category says.
        #
        # On-budget accounts only, like `NEEDS_CATEGORY`. A tracked account's
        # rows are never filed, so "nobody filed it" says nothing there, and
        # rules 8 and 9 already keep them out of income and spending.
        #
        # Ahead of the transfer rules, and deliberately not guarded against a
        # transfer leg the way rule 1 is. Rule 1 names one row, and an opening
        # someone linked IS the move that funded it; this rule names an
        # account's past, and a leg's date puts it there however it is linked.
        # Behind them, an unfiled move to a brokerage made before the start
        # date would still count as savings, and a car sold before it as
        # income (rule 7's carve-out). The partner leg keeps its own reading,
        # by its own account's date.
        #
        # After rule 1, which names the opening row itself and so keeps the
        # more specific reason for it. After the tags, which it can never
        # meet: they read a category, and this reads a row with none.
        (
            and_(
                c.own_on_budget == True,  # noqa: E712
                c.before_budget_start,
                ~c.categorized,
            ),
            ActivityClass.OPENING_BALANCE,
            ActivityReason.BEFORE_BUDGET_START,
        ),
        # Where the money went decides the class, not whether the user bothered to
        # categorize it. An uncategorized transfer to a brokerage is still saving:
        # it leaves the budget and stays in net worth. Requiring a category here
        # meant those legs fell to the neutral bucket below and vanished from the
        # savings rate — and YNAB exports are full of uncategorized
        # tracking-account transfers.
        #
        # Only an asset the user says counts as savings, though. Buying a car
        # moves money into a tracked asset too, and calling that saving said a
        # household that bought a $9,000 car saved $9,000 that month — and
        # selling it later un-saved it. A non-savings asset is treated like an
        # outside payee on the budget side: see rule 7's carve-out.
        (
            and_(
                c.transfer_leg,
                c.tracked_counterpart,
                ~c.counterpart_is_liability,
                c.counterpart_counts_as_savings,
            ),
            ActivityClass.SAVINGS,
            ActivityReason.TRANSFER_TO_TRACKED_ASSET,
        ),
        (
            and_(c.transfer_leg, c.tracked_counterpart, c.counterpart_is_liability),
            ActivityClass.DEBT_PRINCIPAL,
            ActivityReason.TRANSFER_TO_TRACKED_DEBT,
        ),
        # What remains is movement between two on-budget accounts (both legs sit
        # inside the budget, so counting either double-counts), or a leg whose
        # counterpart could not be resolved. A CATEGORIZED unresolvable leg falls
        # past this to the spending rules — it keeps the meaning its category gives
        # it rather than disappearing into a neutral bucket.
        #
        # The carve-out: the ON-budget leg of a transfer with a tracked asset
        # that does not count as savings is not neutral. Money arriving from a
        # car sale is income ready to assign (rule 11) — unless it lands on a
        # card, which is never paid income (rule 10); money leaving to buy one
        # is spending (the default). The off-budget leg of the same transfer
        # still lands here — dropping it to rule 8 would call the sale an
        # investment loss inside the vehicle account.
        (
            and_(
                c.transfer_leg,
                ~c.categorized,
                ~and_(
                    c.own_on_budget == True,  # noqa: E712
                    c.tracked_counterpart,
                    ~c.counterpart_is_liability,
                    ~c.counterpart_counts_as_savings,
                ),
            ),
            ActivityClass.TRANSFER_INTERNAL,
            ActivityReason.INTERNAL_TRANSFER,
        ),
        (
            and_(c.own_on_budget == False, ~c.own_is_liability),  # noqa: E712
            ActivityClass.INVESTMENT_RETURN,
            ActivityReason.TRACKED_ASSET_ACTIVITY,
        ),
        (
            and_(c.own_on_budget == False, c.own_is_liability),  # noqa: E712
            ActivityClass.DEBT_INTEREST,
            ActivityReason.TRACKED_DEBT_ACTIVITY,
        ),
        # Rule 10: money arriving on a card with no category is never income.
        # A card is paid down, not paid: such a row is the card's side of a
        # payment whose checking side was never linked, or a refund nobody has
        # filed yet. Rule 11 read it by its sign alone, so an unlinked $500
        # payment was $500 of income — money the household already had,
        # arriving a second time — and the card's own name rose into Income
        # by Source.
        #
        # TRANSFER_INTERNAL, because that is the class the same payment takes
        # once it is linked (rule 7): money moving between two of the
        # household's own accounts, which no report counts. The budget reads it
        # the same way — an unfiled card credit lowers what the card owes and
        # reaches no envelope (`txn_filters.UNCLAIMED_CARD_ROW`). Not
        # DEBT_PRINCIPAL: that is money leaving the budget for a tracked debt,
        # which the savings rate and Cost of living count, and the card's
        # purchases are already counted as spending — counting what paid them
        # off as well counts them twice. Not negative SPENDING either: a refund
        # nets against the category it is filed to, and until it is filed
        # there is no category to net it against.
        #
        # On-budget liabilities, as `txn_filters.CARD_ACCOUNT` means a card: a
        # line of credit behaves the same. Unguarded against a transfer leg,
        # because the only one that can arrive here is rule 7's carve-out — a
        # car sold straight onto the card — and that money reaches no envelope
        # either. A credit someone filed keeps its filing: a rewards credit
        # filed to Ready to Assign is income because they said so (rule 11).
        (
            and_(
                c.own_on_budget == True,  # noqa: E712
                c.own_is_liability,
                c.amount_positive,
                ~c.categorized,
            ),
            ActivityClass.TRANSFER_INTERNAL,
            ActivityReason.UNFILED_CARD_CREDIT,
        ),
        # An inflow category is income whichever way the money moved: a reversed or
        # clawed-back paycheck is negative income, not spending. Sign still decides
        # for UNcategorized rows, where it is the only signal available.
        (
            or_(and_(c.amount_positive, ~c.categorized), c.in_system_group),
            ActivityClass.INCOME,
            ActivityReason.UNCATEGORIZED_INFLOW,
        ),
    ]


#: How the shipped expression reaches those columns: correlated subqueries,
#: evaluated per row.
_SUBQUERY_INPUTS = _Inputs(
    own_on_budget=_own_on_budget,
    own_is_liability=_own_is_liability,
    counterpart_is_liability=_counterpart_is_liability,
    tracked_counterpart=_TRACKED_COUNTERPART,
    counterpart_counts_as_savings=_counterpart_counts_as_savings,
    transfer_leg=TRANSFER_LEG,
    starting_balance=STARTING_BALANCE_ROW,
    # NOT EXISTS is exactly "dated before": the row's own account always
    # resolves (`account_id` is NOT NULL behind an FK), so the EXISTS fails
    # only on the date.
    before_budget_start=not_(AFTER_BUDGET_START),
    **_ROW_FACTS,
)


# ─── The same rules, reading joined columns ──────────────────────────────────
#
# Every join below is to a primary key, so each matches at most once and the
# result stays one row per transaction. That is load-bearing rather than
# incidental: a join matching twice would multiply every total computed through
# the expression while still looking like a number. `class_agreement.py` checks
# it directly, and `assert_activity_class_partition` checks it at 48 more sites.

_own_acct = aliased(Account, name="own_acct")
_partner_txn = aliased(Transaction, name="partner_txn")
_transfer_payee = aliased(Payee, name="xfer_payee")
_counterpart_acct = aliased(Account, name="counterpart_acct")

#: The counterpart account id, joined rather than looked up twice per row. Same
#: precedence as COUNTERPART_ACCOUNT_ID: the partner link is the strong signal,
#: an orphaned leg falls back to the account its transfer payee names.
_joined_counterpart_id = func.coalesce(_partner_txn.account_id, _transfer_payee.transfer_account_id)

#: NULL when the join found nothing, which is the same three-valued hazard the
#: subquery version documents — so both ends are coalesced identically. An
#: unresolvable counterpart reads as on-budget (so not "tracked") and as an
#: asset, exactly as before.
_joined_counterpart_on_budget = func.coalesce(_counterpart_acct.on_budget, True)

_JOINED_INPUTS = _Inputs(
    own_on_budget=_own_acct.on_budget,
    own_is_liability=_own_acct.classification == _LIABILITY,
    counterpart_is_liability=(
        func.coalesce(_counterpart_acct.classification, "asset") == _LIABILITY
    ),
    tracked_counterpart=not_(_joined_counterpart_on_budget),
    counterpart_counts_as_savings=func.coalesce(_counterpart_acct.counts_as_savings, True),
    # `transfer_account_id IS NOT NULL` on the joined payee is exactly what the
    # TRANSFER_PAYEE EXISTS asks, and is two-valued for the same reason.
    transfer_leg=or_(
        Transaction.transfer_id.isnot(None),
        _transfer_payee.transfer_account_id.isnot(None),
    ),
    # The same joined payee — it is the row's own, joined on `payee_id` — read
    # for its name. IS NOT DISTINCT FROM, not `=`, because a payee-less row
    # joins NULL and must read "not a starting balance", never UNKNOWN: the
    # EXISTS in `STARTING_BALANCE_ROW` is two-valued, and so is this.
    starting_balance=_transfer_payee.name.is_not_distinct_from(STARTING_BALANCE_PAYEE),
    # The own account is already joined for `own_on_budget`; its start date is
    # read through the one comparison `AFTER_BUDGET_START` uses.
    before_budget_start=not_(dated_from_budget_start(_own_acct.budget_start_date)),
    **_ROW_FACTS,
)

#: The shipped rules, reading joined columns.
RULES: list[Rule] = _rules(_JOINED_INPUTS)

#: Every reason in the order the rules test it, first-match-wins. Where one
#: figure gathers rows that several rules decided, this says which of them
#: speaks for it — the classifier's own order: a user's tag before an inference.
REASON_PRIORITY: tuple[ActivityReason, ...] = (
    *(reason for _, _, reason in RULES),
    ActivityReason.DEFAULT_SPENDING,
)

#: A transfer leg whose other side is a tracked, off-budget account: the
#: condition the TRANSFER_TO_TRACKED_* rules test, read from the same joined
#: inputs, so "where did this money go" is answered by the columns that decided
#: its class. Apply `apply_class_joins` with it; `TRACKED_COUNTERPART_ACCOUNT`
#: is the joined account it names.
TRACKED_TRANSFER = and_(_JOINED_INPUTS.transfer_leg, _JOINED_INPUTS.tracked_counterpart)
TRACKED_COUNTERPART_ACCOUNT = _counterpart_acct


def apply_class_joins(stmt: Select) -> Select:
    """Bring in the columns ACTIVITY_CLASS reads.

    Must be applied to any query that selects, filters or groups by the class
    or reason expressions. Forgetting leaves the aliased tables unjoined in the
    FROM, which is a cartesian product: SQLAlchemy warns, and pyproject
    promotes that warning to an error so it fails a test rather than inflating
    a total.

    The statement must already be anchored on `transactions` — selecting at
    least one Transaction column, or having it as the explicit FROM — since
    these joins chain from it. Every consumer does; a query that selected only
    the CASE would not, which is a real way to get a cartesian product while
    doing everything else right.
    """
    return (
        stmt.outerjoin(_own_acct, _own_acct.id == Transaction.account_id)
        .outerjoin(_partner_txn, _partner_txn.id == Transaction.transfer_id)
        .outerjoin(_transfer_payee, _transfer_payee.id == Transaction.payee_id)
        .outerjoin(_counterpart_acct, _counterpart_acct.id == _joined_counterpart_id)
    )


#: The class of a transaction row. Use in select(), group_by() and where() —
#: and apply CLASS_JOINS to the same query, or the aliased tables it reads land
#: in the FROM unjoined and every total multiplies.
ACTIVITY_CLASS = case(
    *[(condition, literal(cls.value)) for condition, cls, _ in RULES],
    else_=literal(ActivityClass.SPENDING.value),
)

#: Which rule fired, for explaining a row to the user.
ACTIVITY_REASON = case(
    *[(condition, literal(reason.value)) for condition, _, reason in RULES],
    else_=literal(ActivityReason.DEFAULT_SPENDING.value),
)

# ─── The same rules, about a row that does not exist ─────────────────────────
#
# The Guide's "How money counts" explorer asks what a $1,000 transfer from
# checking to a brokerage WOULD count as. Answering it in TypeScript would be a
# second rule ladder, and a ladder with two implementations drifts (CLAUDE.md,
# "One implementation each"). Answering it by writing rows and reading them
# back would be a transaction the user never made.
#
# So the rules are handed literal booleans instead of columns, and the CASE is
# evaluated with no FROM at all. Chosen over making `_rules` generic over an
# operator set with a Python evaluator beside it: that would be a second
# *evaluator* of the one rule list — three-valued `and_`/`~` semantics, the
# `== True` comparisons — which then needs its own differential test to prove
# it evaluates the list the way Postgres does. Here there is nothing to prove:
# Postgres evaluates exactly the CASE the reports run, only its leaves differ,
# and `_Inputs` already names every leaf the harness compares.


@dataclass(frozen=True)
class LegFacts:
    """Everything the rules read about one row, as plain booleans.

    The field names are `_Inputs`'s, one for one — `literal_inputs` refuses
    anything else by construction, so a new input to the rules is a new field
    here or a TypeError, never a silently defaulted guess.
    """

    own_on_budget: bool
    own_is_liability: bool
    transfer_leg: bool
    #: The row is under the Starting Balance payee. May be true beside
    #: `transfer_leg`: a linked opening is a real shape, and the rules say
    #: the transfer wins.
    starting_balance: bool
    #: The row predates its own account's `budget_start_date`.
    before_budget_start: bool
    #: The counterpart is resolvable and off budget. False for a plain row.
    tracked_counterpart: bool
    #: Coalesced to False (asset) with no counterpart, as both column readers do.
    counterpart_is_liability: bool
    #: Coalesced to True with no counterpart, as both column readers do.
    counterpart_counts_as_savings: bool
    categorized: bool
    savings_sent_out: bool
    tagged_debt: bool
    in_system_group: bool
    amount_positive: bool

    def __post_init__(self) -> None:
        # A tag or a system group belongs to a category; a row cannot have one
        # without the other, and the rules would answer a question no real row
        # could ask.
        if (self.savings_sent_out or self.tagged_debt or self.in_system_group) and not (
            self.categorized
        ):
            raise ValueError("a tagged or system-group row must be categorized")


def literal_inputs(facts: LegFacts) -> _Inputs:
    """`_Inputs` whose every leaf is a bound boolean literal."""
    return _Inputs(
        **{name: literal(value, Boolean()) for name, value in vars(facts).items()},
    )


def literal_class_query(facts: LegFacts) -> Select:
    """`SELECT <class CASE>, <reason CASE>` for one hypothetical row, no FROM.

    Built from `_rules` and the same CASE shape as ACTIVITY_CLASS and
    ACTIVITY_REASON, so executing it returns what the shipped expression would
    say about a real row carrying these facts. The caller executes it; this
    module stays free of sessions.
    """
    rules = _rules(literal_inputs(facts))
    return select(
        case(
            *[(condition, literal(cls.value)) for condition, cls, _ in rules],
            else_=literal(ActivityClass.SPENDING.value),
        ).label("cls"),
        case(
            *[(condition, literal(reason.value)) for condition, _, reason in rules],
            else_=literal(ActivityReason.DEFAULT_SPENDING.value),
        ).label("reason"),
    )


@dataclass(frozen=True)
class RuleInfo:
    """One rule of the ladder, for showing it rather than running it."""

    cls: ActivityClass
    reason: ActivityReason
    #: The system tag key the rule reads, or None for a rule about accounts.
    tag_key: str | None
    #: The savings mode the rule requires of that tag's category, or None.
    savings_mode: str | None
    #: Every tag the rule reads (`TagInput.tag_keys`); empty for an account rule.
    tag_keys: tuple[str, ...]


def rule_ladder() -> list[RuleInfo]:
    """The rules in first-match-wins order, then the spending default.

    A rule's tag key is found by walking its condition for the tag inputs
    rather than by listing which rules are tag rules, so a rule that starts or
    stops reading a tag changes what the Guide shows with no second edit.
    """
    inputs = literal_inputs(LegFacts(**dict.fromkeys(LegFacts.__dataclass_fields__, False)))
    markers = {id(getattr(inputs, field)): tag for field, tag in TAG_INPUTS.items()}
    ladder: list[RuleInfo] = []
    for condition, cls, reason in _rules(inputs):
        tags = [markers[id(node)] for node in visitors.iterate(condition) if id(node) in markers]
        ladder.append(
            RuleInfo(
                cls=cls,
                reason=reason,
                tag_key=tags[0].tag_key if tags else None,
                savings_mode=tags[0].savings_mode if tags else None,
                tag_keys=tags[0].tag_keys if tags else (),
            )
        )
    ladder.append(
        RuleInfo(
            cls=ActivityClass.SPENDING,
            reason=ActivityReason.DEFAULT_SPENDING,
            tag_key=None,
            savings_mode=None,
            tag_keys=(),
        )
    )
    return ladder


#: Joins a query must apply before it can use the expressions above.
#:
#: A separate symbol rather than something callers just remember, because one
#: caller cannot remember: `tests/integration/invariants.py` asserts that the
#: classes partition every posted leaf row, and it counts rows to do it — which
#: is exactly the check that catches a join matching more than once. That check
#: is only worth anything if it builds its query the way the reports build
#: theirs, and it has no other way to know how they do. Reading this keeps the
#: two in step across all 48 of its call sites.
CLASS_JOINS: Callable[[Select], Select] | None = apply_class_joins

#: A row that is income: what Income by Source and both Cash Flow Sankey modes
#: count, and the same class Income vs Expenses reads from its partition.
#: Apply `apply_class_joins` with it. Account scope stays the caller's —
#: on-budget by default, or the user's explicit selection.
#:
#: **The class decides, never the sign.** Budgeted-mode Sankey summed
#: `amount > 0` split parents, so a 3,000 paycheque and a 400 clawback read
#: 3,000 there and 2,600 everywhere else, and flipping the Sankey between its
#: modes changed "Income" although the mode is about spending. A refund or a
#: brokerage withdrawal counted as income too. LEAF rather than PARENT_ROW
#: because a split parent carries no category and so no class of its own.
INCOME_ROW = and_(
    NOT_DELETED,
    POSTED,
    LEAF,
    CASH_FLOW_ROW,
    ACTIVITY_CLASS == ActivityClass.INCOME.value,
)

#: Every row but an account's starting balance, for a report that lists or
#: draws rows of every class rather than counting a chosen few. Apply
#: `apply_class_joins` with it.
#:
#: A starting balance is where an account's counting begins, not money that
#: moved. The class-counting reports leave it out by never asking for it; the
#: three that take every class have to say so. The Cash Flow Sankey drew a
#: card's opening debt as an "Uncategorized" expense branch, the Event Timeline
#: made a card's -9,200 opening its "Largest Transaction", and Cash Projection
#: sampled an account opened inside its history as a deposit of its balance.
NOT_OPENING_BALANCE = ACTIVITY_CLASS != ActivityClass.OPENING_BALANCE.value

#: Its complement: the rows through which an account arrived in the register —
#: its Starting Balance, and the unfiled history from before its budget start.
#: What the balance charts mark as "started tracking" (`domain.tracking_start`)
#: and leave out of a like-for-like change. Apply `apply_class_joins` with it.
OPENING_BALANCE_ROW = ACTIVITY_CLASS == ActivityClass.OPENING_BALANCE.value


# ─── The previous implementation, kept as a test oracle ──────────────────────
#
# Correlated scalar subqueries: the same rules reading the same columns, one
# lookup per row per rule. Replaced because the CASE short-circuits, so the
# common row — ordinary spending, matching no rule — fell through every arm and
# paid the maximum number of subplan executions. Over a 41k-row register a
# three-year monthly aggregate cost 342 ms against 13 ms for the joined form.
#
# Kept, and only ever imported by tests, because it is the thing that makes the
# joined version checkable: `tests/integration/class_agreement.py` requires the
# two to classify every row of a realistic budget identically, class and reason
# both. Delete this and that test has nothing left to compare against.

RULES_SUBQUERY: list[Rule] = _rules(_SUBQUERY_INPUTS)

ACTIVITY_CLASS_SUBQUERY = case(
    *[(condition, literal(cls.value)) for condition, cls, _ in RULES_SUBQUERY],
    else_=literal(ActivityClass.SPENDING.value),
)

ACTIVITY_REASON_SUBQUERY = case(
    *[(condition, literal(reason.value)) for condition, _, reason in RULES_SUBQUERY],
    else_=literal(ActivityReason.DEFAULT_SPENDING.value),
)


#: The classes a spending report means by "spending" — everything a household
#: would call money going out, and nothing that merely moves or grows it.
SPENDING_CLASSES = (ActivityClass.SPENDING,)
#: Money that left the budget but stayed in the household's net worth.
SAVINGS_CLASSES = (ActivityClass.SAVINGS, ActivityClass.DEBT_PRINCIPAL)

#: What "a month costs to run" means: spending, plus the cash side of a payment
#: into a tracked debt. Read by the Essentials report, Cost of Living, the
#: Overview card and the Guide's emergency-fund target — one tuple, because a
#: category counted in one of those must be counted in all of them.
#:
#: Deliberately NOT `SPENDING_CLASSES`. A spending report is right to leave
#: DEBT_PRINCIPAL out: paying down principal moves net worth between columns
#: rather than consuming it. But a household that stops paying its mortgage
#: does not keep its house, so the payment is a cost of living whether or not
#: it also buys equity — and until this existed, tagging a mortgage Essential
#: did nothing at all, silently, because the payment classes DEBT_PRINCIPAL.
#:
#: DEBT_INTEREST is absent on purpose, and adding it would be theatre: the
#: rules above only ever emit it on an OFF-budget liability account, which
#: every reader here excludes with ON_BUDGET_ACCOUNT. The cash-side transfer is
#: the whole payment anyway — principal, interest and escrow together — which
#: is the figure someone means by "my mortgage is $3,000".
#:
#: The divergence from SPENDING_CLASSES is pinned by
#: tests/integration/test_essentials_count_debt_payments.py, which fails if the
#: two are ever made equal.
COST_OF_LIVING_CLASSES = (ActivityClass.SPENDING, ActivityClass.DEBT_PRINCIPAL)

#: Everything that left the budget: spending, plus the money that merely moved
#: or grew. This is what a spending report means when the reader opts in to the
#: fuller picture — "where did it all go", rather than "what did I consume".
#:
#: Named here rather than built at each call site because it now has two: the
#: reports router's `include_savings` flag and the chat's spending tool. Two
#: places assembling the same tuple is how the badge and the register came to
#: disagree.
SPENDING_WITH_SAVINGS_CLASSES = SPENDING_CLASSES + SAVINGS_CLASSES


def class_magnitude(buckets: Mapping[str, Decimal], cls: ActivityClass) -> Decimal:
    """An outflow class's signed total (class value -> sum), as a positive number.

    Outflow rows are stored negative and every consumer reports magnitudes, so
    every consumer flipped the sign itself — each with its own copy of the
    comment explaining why. Three copies is three chances for one of them to
    keep the sign through a refactor and quietly report a negative savings rate.

    Here rather than in the report service because the savings-rate dialog's
    contributors (`report_basics.savings_contributors`) flip each part by the
    rule the cards flip the whole by; otherwise the parts need not sum to the
    figure the card divided. A net inflow — money drawn back out of savings —
    comes out negative, and stays negative.
    """
    return -buckets.get(cls.value, Decimal("0"))


def explain(reason: str) -> str:
    """Prose for a reason code, safe for an unknown value from an older row."""
    if reason in SPLIT_REASON_TEXT:
        return SPLIT_REASON_TEXT[reason]
    try:
        return REASON_TEXT[ActivityReason(reason)]
    except (ValueError, KeyError):
        return "it did not match any specific rule"


# ─── Split parents ───────────────────────────────────────────────────────────
#
# One home for "what does this split count as", because two places show a
# split parent with a class. The Timeline rolled the legs up and the editor's
# classification endpoint did not, so an all-savings split was a Savings dot on
# the Timeline and "ordinary spending from a budget account" in the editor.

#: The label of a split whose legs do not share one class. Served, never
#: guessed at: falling back to the amount's sign is the mislabelling this
#: taxonomy exists to end.
SPLIT_LABEL = "Split"

#: Reason codes for a split parent. Not `ActivityReason` members: no SQL rule
#: emits them, and every member of that enum must fire on a leaf row.
SPLIT_REASON_TEXT: dict[str, str] = {
    "split_legs_agree": "every line of the split counts this way",
    "split_legs_differ": "its lines count in different ways, and each is counted on its own",
}


def split_leg_classes(parent_ids: Sequence[Any]) -> Select:
    """`(parent id, class)` for every live leg of these split parents.

    One query for a page of parents rather than one per row. Live legs only:
    editing or undoing a split soft-deletes its old legs and leaves them
    pointing at the parent.
    """
    return apply_class_joins(
        select(Transaction.parent_transaction_id, ACTIVITY_CLASS.label("cls")).where(
            Transaction.parent_transaction_id.in_(parent_ids), NOT_DELETED
        )
    )


def rolled_up_classes(leg_rows) -> dict[Any, str | None]:
    """{parent id: its class} from `split_leg_classes` rows.

    One distinct class among the legs IS the parent's class. Anything else is
    honestly mixed, and the answer is None — shown as `SPLIT_LABEL`. A parent
    with no live legs is absent, which reads the same.
    """
    found: dict[Any, set[str]] = {}
    for parent_id, cls in leg_rows:
        found.setdefault(parent_id, set()).add(cls)
    return {pid: next(iter(c)) if len(c) == 1 else None for pid, c in found.items()}


def class_label(cls: str | None) -> str:
    """The display label for a class, or `SPLIT_LABEL` for a mixed split."""
    return SPLIT_LABEL if cls is None else CLASS_LABEL[ActivityClass(cls)]


def split_reason(cls: str | None) -> str:
    """The reason code for a split parent whose rolled-up class is `cls`."""
    return "split_legs_differ" if cls is None else "split_legs_agree"


def counted_classes(
    include: Sequence[ActivityClass] | None = None, *, scoped_accounts: bool = False
) -> set[str]:
    """The class VALUES a spending rollup counts — the one statement of the
    class set and its widening. `counted_class_filter` is the same set as a
    WHERE clause; there is no third spelling.

    Defaults to spending alone. A transfer to a brokerage or a mortgage is
    money leaving the budget, but it is not money spent, and counting it as
    spending skews every average. Callers that want the wider picture pass
    the classes they mean.

    `scoped_accounts` says the user made an explicit account selection —
    `txn_filters.account_scope` returns it — which overrides the on-budget
    default, so they may be looking straight at a tracked account, whose
    outflows classify `investment_return` (brokerage fees) or `debt_interest`
    (loan interest) and never `spending`. Without widening, picking
    "Brokerage" in the account filter drew an empty chart.

    The widening was written three times and the third copy did not have it,
    so a tracked account drew nothing on Spending Trends beside a populated
    Pareto. Then the predicate form lived in services beside this set, kept
    in step by a docstring cross-reference, and read by the Breakdown and
    Payee Analysis while three other rollups read this.
    """
    values = {c.value for c in (include or SPENDING_CLASSES)}
    if scoped_accounts:
        values |= {ActivityClass.INVESTMENT_RETURN.value, ActivityClass.DEBT_INTEREST.value}
    return values


def counted_class_filter(
    include: Sequence[ActivityClass] | None = None, *, scoped_accounts: bool = False
) -> ColumnElement[bool]:
    """`counted_classes` as a WHERE clause, for a query that filters on the
    class rather than selecting it.

    The caller must also apply `apply_class_joins`. This is the one place the
    class is used without the joins visibly beside it, and a query with the
    predicate and no joins is a cartesian product — which `pyproject.toml`
    promotes from a warning to a test failure.
    """
    return ACTIVITY_CLASS.in_(sorted(counted_classes(include, scoped_accounts=scoped_accounts)))


#: The system tags whose categories' outflows plan reports count as spent even
#: though their class is not spending — `domain.plan.plan_effect`'s exception,
#: stated as data so the Guide's explorer can say so without a second list.
#: Every savings category, in either mode.
#:
#: **Why a savings category is the exception.** Whatever its mode, money
#: leaving a Savings (or Emergency fund) envelope is money the household
#: planned to leave, and it can class as something other than spending:
#: SAVINGS by rule 2 when the envelope counts its savings as they are sent
#: out, and SAVINGS by rule 5 when a kept-here envelope moves its balance to a
#: tracked savings account. Counting the envelope's assignments but not that
#: outflow is a phantom underspend: a Vacation Savings envelope assigned 195 a
#: month and drained by a 390 flight read +390 against its plan forever, the
#: gap #182 closed for `long_term_expense`. So against the plan it is spent,
#: in either mode. "Did this leave the budget as saving?" is a different
#: question, still answered by the class alone: the savings rate, the spending
#: rollups and the necessity tiers read their own row sets and do not move
#: (pinned by `test_report_envelope_rules.py::TestASavingsTaggedEnvelope`).
#:
#: An untagged envelope stays out: its transfer to a brokerage is saving the
#: plan never meant as spending (`TestThePlannedSpendUniverse`).
#: `long_term_expense` needs no arm — its payout classes SPENDING since #182 —
#: and `debt_principal` is money no plan report has ever counted as spent.
#:
#: Nor is a Starting Balance someone filed to an envelope, although the
#: envelope's Activity carries it as it carries any row filed there: it
#: classes OPENING_BALANCE, which moves neither side of a plan. So a plan
#: report and the budget page part by exactly those openings — bounded to
#: ones a person filed by hand, since IGAB's own writers and a YNAB import
#: never file an opening to an ordinary envelope, and pinned by
#: `test_opening_balance_class.py::TestThePlanReportsLeaveAFiledOpeningOut`.
PLANNED_SPEND_TAG_KEYS: tuple[str, ...] = SAVINGS_CATEGORY_KEYS


# ─── Necessity tiers ─────────────────────────────────────────────────────────
#
# Two nested sets, from a design conversation with the household's second user:
#
#   "cost of living would be anything that comes out of my account on a monthly
#    basis that's not discretionary, like utilities, mortgage payment, any debt
#    payments, subscriptions, etc. essentials would only be the things that are
#    100% necessary, so mortgage payment is in there but subscriptions aren't...
#    seeing a report that shows the difference in those two could be a good way
#    to identify areas to cut back and save on or things to shed in some kind
#    of emergency event"
#
# The GAP is the product. Before this, both reports read one tag and one class
# tuple — Cost of Living was the Essentials table rolled up by group, and its
# own docstring said so ("Nothing new is queried... Only the rollup is new").
# The only difference a user could see between the two screens was a calendar
# artifact from three different windows.
#
# **The nesting is structural, not asserted.** The wider tier's tag keys are
# the narrower tier's plus its own (`TIER_TAG_KEYS`), and its predicate only
# adds a disjunct, so Essentials ⊆ Cost of Living cannot drift and needs no
# invariant policing it. An invariant that can only be satisfied is
# decoration; this is the mechanism instead.
#
# The class tuple stays shared. `COST_OF_LIVING_CLASSES` answers what a row
# does to net worth, which is the same question for both tiers — the tiers
# differ in MEMBERSHIP, not in class. Expressing the nesting as a second class
# tuple would fight `TestTheDivergenceIsDeliberate` for no gain.


class NecessityTier(StrEnum):
    """Which necessity question a figure answers."""

    #: What a household could not cut. Sizes the emergency fund, so it stays
    #: the lean figure — see the deliberate divergence pinned in
    #: `tests/integration/test_necessity_tiers.py`.
    ESSENTIAL = "essential"
    #: Everything non-discretionary. Essentials plus the committed-but-sheddable,
    #: plus debt principal by class.
    COST_OF_LIVING = "cost_of_living"


#: The system tag keys each tier reads — the one statement of it. `tier_scope`
#: builds its tag arm from this, and `_necessity_scope`'s "has the household
#: chosen anything" count and the Essentials seed list read it too. They had
#: to ask about the same tags and did not: the count kept reading payee tags
#: long after the predicate stopped, and the mapping was spelled twice more
#: (literal key lists here, and an `ESSENTIAL_TAGGED`/`COST_OF_LIVING_TAGGED`
#: pair in txn_filters) with a docstring as the only thing keeping them in step.
#:
#: Each tier reads its own tag and every tag that implies it
#: (`domain.tag_implication.keys_counting_as`). Essential implies Cost of
#: living there — the one place that is written — so the wide tier's keys
#: include the lean tier's by construction, and Essentials ⊆ Cost of Living
#: holds for the tag arms without a test saying so. The same relation is what
#: ticks an Essential category on the Cost of living checklist and keeps the
#: import review from offering it Cost of living.
#:
#: Categories only. The Essential arm was `or_(category_tagged, payee_tagged)`,
#: and the payee arm was the last thing reading a payee tag for meaning. Tags
#: on payees are retired: the app had already reached this conclusion once for
#: Subscription (migration b8e5d1c73a49 — "a household files its subscriptions
#: into categories far more reliably than it tags each payee") and the live
#: evidence agreed, with zero system payee tags applied across a real budget.
#: What that drops: an uncategorized row at a payee tagged Essential no longer
#: counts as essential spending. It needs a category, which is the thing the
#: app can act on.
TIER_TAG_KEYS: dict[NecessityTier, tuple[str, ...]] = {
    NecessityTier.ESSENTIAL: keys_counting_as(ESSENTIAL_KEY),
    # Non-discretionary but not strictly necessary: subscriptions, a
    # home-maintenance sinking fund, a gym membership you would cancel in a
    # genuine emergency but pay every month otherwise — and every Essential.
    NecessityTier.COST_OF_LIVING: keys_counting_as(COST_OF_LIVING_KEY),
}


def basis_is_chosen(basis: str) -> bool:
    """Whether a necessity figure was measured over what the household chose —
    categories bound in the Guide ("bound") or its tags ("tag") — rather than
    the "all" fallback `_necessity_scope` returns when nothing is chosen.

    "all" is every category: the burn rate. Quoted as Essentials it says the
    household could not cut a single thing, and it fired "what you could not
    cut costs more than you take home" on spending that could be cut. A
    figure on that basis is unknown, not everything. Said once, here: the
    Essentials headline, both Cost of Living tiers and its notes all read it,
    and they had three spellings of it.
    """
    return basis != "all"


def tier_scope(tier: NecessityTier):
    """The membership predicate for one tier.

    Debt principal enters Cost of Living by CLASS rather than by tag, which is
    what delivers "any debt payments" without asking a household to tag each
    loan envelope. **Payments only**: the class also marks money coming IN
    from a tracked loan — a disbursement, a HELOC draw — and that netted
    against the tier, so $5,000 of loan proceeds read as a negative cost of
    living and a "comfortable" standing for a whole year. The tag arms keep
    netting refunds, as a category's own activity does.
    """
    tagged = category_tagged(*TIER_TAG_KEYS[tier])
    if tier is NecessityTier.ESSENTIAL:
        return tagged
    return or_(
        tagged,
        and_(ACTIVITY_CLASS == ActivityClass.DEBT_PRINCIPAL.value, Transaction.amount < 0),
    )


#: Discretionary spending: SPENDING-class rows outside Cost of living — what a
#: household chose to spend, as against what leaves the account whether or not
#: it feels like it. Read by the Discretionary report
#: (`TransactionRepository.discretionary_by_category_month`) and by the drill
#: behind its figures (`txn_query.TransactionFilters.discretionary`), so a
#: line and the rows it opens are one predicate. Apply `apply_class_joins`.
#:
#: **Not "Non-essential".** That name is taken, and means something narrower:
#: Cost of living minus Essential, the committed spending a lean month could
#: shed (the Cost of Living report's gap). Discretionary is everything outside
#: BOTH tiers — the dinner out, not the gym membership.
#:
#: **SPENDING only, and deliberately not a third `NecessityTier`.** The tiers
#: count `COST_OF_LIVING_CLASSES`, which carries DEBT_PRINCIPAL so a mortgage
#: is a cost of living. The complement of a tier would inherit that class, and
#: so admit money arriving FROM a tracked loan — the $5,000 of proceeds
#: `tier_scope` had to fence off — plus every untagged loan payment the wide
#: tier already counts by class. A loan is not discretionary in either
#: direction; spending is the only class this can mean.
#:
#: What that buys is an identity rather than a hope: over the same window,
#: SPENDING-class net = the wide tier's SPENDING rows + these, row for row.
#: Both start from `CLASS_TOTAL_ROW`, ask one class, and split it on the tag
#: arm `tier_scope` builds from `TIER_TAG_KEYS` — here negated. So it is never
#: "spending minus Cost of living": those row sets differ in class (debt
#: principal), and the difference can go negative. Pinned in
#: tests/integration/test_discretionary.py.
#:
#: Net of refunds, like the tiers' tag arms: a refund filed to Dining Out
#: reduces the figure the way it reduces the envelope's activity. An
#: uncategorized outflow is SPENDING by the default rule and carries no tag,
#: so it is discretionary until someone files it.
#:
#: Here rather than in `txn_filters`, where the row shapes live, because it
#: reads ACTIVITY_CLASS, which is built from that module's constants. The row
#: shape it starts from is `txn_filters.CLASS_TOTAL_ROW`, by name.
DISCRETIONARY_ROW = and_(
    CLASS_TOTAL_ROW,
    ACTIVITY_CLASS == ActivityClass.SPENDING.value,
    not_(category_tagged(*TIER_TAG_KEYS[NecessityTier.COST_OF_LIVING])),
)


#: Dispensable spending: SPENDING-class rows in a category the household
#: tagged Dispensable — what the Dispensable report adds up, and the drill
#: behind its figures (`txn_query.TransactionFilters.dispensable`), so a line
#: and the rows it opens are one predicate. Apply `apply_class_joins`.
#:
#: **Chosen, never inferred, and beside `DISCRETIONARY_ROW` rather than inside
#: it.** Discretionary is everything outside Cost of living, read by Income
#: Split, Payday Effect and their drill; this is the part the household named
#: as something it could do without. Neither reads the other, so tagging an
#: envelope Dispensable moves no figure on those reports — and an Essential
#: envelope tagged Dispensable too counts here and stays a need there.
#:
#: SPENDING only, as Discretionary: a transfer to savings or a debt payment
#: filed in a Dispensable envelope is not a purchase. Net of refunds, as an
#: envelope's activity is. `CLASS_TOTAL_ROW` makes it posted, live, leaf (a
#: split counts its legs, never the parent too) and on-budget.
DISPENSABLE_ROW = and_(
    CLASS_TOTAL_ROW,
    ACTIVITY_CLASS == ActivityClass.SPENDING.value,
    category_tagged(*keys_counting_as(DISPENSABLE_KEY)),
)


#: Income Split's buckets (services/income_split.py), as rows. Every row an
#: income split counts lands in exactly one; the report's tests hold each to
#: the report it must agree with.
#:
#: Needs is the Essentials figure's own predicate — the lean tier's tag arm and
#: `COST_OF_LIVING_CLASSES`, on `CLASS_TOTAL_ROW` (the same rows as
#: `_necessity_rows_where`) — so Needs over the last three complete months IS
#: the Essentials headline, and a mortgage tagged Essential is a need.
ESSENTIAL_ROW = and_(
    CLASS_TOTAL_ROW,
    tier_scope(NecessityTier.ESSENTIAL),
    ACTIVITY_CLASS.in_(COST_OF_LIVING_CLASSES),
)

#: Committed but not essential: SPENDING in a category tagged Cost of living
#: and not Essential — the gym contract, not the dinner out. **Spending only,
#: and by tag only.** The Cost of Living report's "non-essential" gap is the
#: wide tier minus the lean one, and the wide tier admits every untagged debt
#: payment BY CLASS; taking the gap here would count those payments once as a
#: want and again as debt repaid.
COMMITTED_ROW = and_(
    CLASS_TOTAL_ROW,
    ACTIVITY_CLASS == ActivityClass.SPENDING.value,
    category_tagged(*TIER_TAG_KEYS[NecessityTier.COST_OF_LIVING]),
    not_(category_tagged(*TIER_TAG_KEYS[NecessityTier.ESSENTIAL])),
)

#: A payment into a tracked debt that is not a need: DEBT_PRINCIPAL leaving
#: the budget, from a category not tagged Essential — or from no category at
#: all, which is still a payment. **Outflows only**, as `tier_scope` fences
#: the wide tier: the class also marks money arriving FROM a loan (a HELOC
#: draw, a disbursement), and netting that in would read $5,000 of proceeds as
#: $5,000 of negative debt repayment. The Savings Rate's `debt_principal`
#: nets both ways; this deliberately does not.
NON_ESSENTIAL_DEBT_OUTFLOW = and_(
    CLASS_TOTAL_ROW,
    ACTIVITY_CLASS == ActivityClass.DEBT_PRINCIPAL.value,
    Transaction.amount < 0,
    not_(category_tagged(*TIER_TAG_KEYS[NecessityTier.ESSENTIAL])),
)
