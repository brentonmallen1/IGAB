"""Declarative building blocks for the sample budget.

Pure data, no I/O. Every date is relative to a generation anchor so the
sample always ends "today" regardless of when it is created, and every
amount variation comes from cycled lists — no randomness, so two runs with
the same anchor produce identical data.

Tiers: one spec serves both the light "starter" demo and the "full" complex
household. Every element carries the tiers it belongs to; the starter is a
strict subset of the full data (elements default to both tiers, full-only
elements are tagged ("full",)), so the starter's curated invariants never
drift from the richer dataset.
"""

import calendar
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

BOTH_TIERS = ("starter", "full")


def shift_months(anchor: date, months_ago: int) -> tuple[int, int]:
    """(year, month) of the month `months_ago` before the anchor's month."""
    total = anchor.year * 12 + (anchor.month - 1) - months_ago
    return total // 12, total % 12 + 1


@dataclass(frozen=True)
class RelDate:
    """A date expressed relative to the anchor month.

    months_ago=0 is the anchor's own month; negative values reach into the
    future (used for target dates). The day is clamped to the month length.
    """

    months_ago: int
    day: int

    def resolve(self, anchor: date) -> date:
        year, month = shift_months(anchor, self.months_ago)
        day = min(self.day, calendar.monthrange(year, month)[1])
        return date(year, month, day)


@dataclass(frozen=True)
class AccountSpec:
    name: str
    account_type: str  # registry key; classification derives from the type row
    on_budget: bool = True
    #: None takes the type's default (`AccountType.default_counts_as_savings`).
    counts_as_savings: bool | None = None
    #: Valid only on an off-budget asset that counts as savings; the generator
    #: refuses any other shape (`AccountRepository.require_emergency_fund_shape`).
    counts_toward_emergency_fund: bool = False
    opening_balance: Decimal = Decimal("0")
    sort_order: int = 0
    is_closed: bool = False
    #: The account came with a YNAB import (`Account.from_import`) — set on an
    #: anchored scenario's card, the only place a late arrival can be shown.
    from_import: bool = False
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class TargetSpec:
    target_type: str
    amount: Decimal
    target_date: RelDate | None = None
    check_after_day: int | None = None
    #: Weekly targets only: 0=Monday … 6=Sunday.
    weekday: int | None = None
    #: Monthly or weekly only: "Stop at $L" (`CategoryTarget.target_limit`).
    limit: Decimal | None = None


@dataclass(frozen=True)
class CategorySpec:
    name: str
    target: TargetSpec | None = None
    tags: tuple[str, ...] = ()
    linked_account: str | None = None
    # The zero-based budget assigned each month. When a month's spending would
    # push the envelope negative, the generator tops the assignment up ("money
    # was moved to cover it"), so history never shows accidental overspending.
    # None ⇒ assigned = that month's spending exactly (bill-like categories).
    monthly_budget: Decimal | None = None
    # Exactly one category absorbs the income surplus so TBA lands on the
    # spec's target — the classic "sweep leftovers into savings" habit.
    sweep_remainder: bool = False
    # Present ⇒ this category's current month is assigned exactly this much
    # BELOW its spending to date, guaranteeing one intentional overspend.
    overspend_this_month: Decimal | None = None
    # Skip the inference above entirely — `ExplicitAssignment` says what this
    # category gets. The inference funds a bill-like category to exactly what
    # it spent, which is right for a household and fatal for a scenario about
    # a month ending SHORT: it tops the shortfall up and nothing ever rides.
    assignments_are_explicit: bool = False
    is_archived: bool = False
    tiers: tuple[str, ...] = BOTH_TIERS
    #: `Category.savings_mode` — None lets the tags decide
    #: (`category_filters.SAVINGS_ROLE`).
    savings_mode: str | None = None


@dataclass(frozen=True)
class GroupSpec:
    name: str
    categories: tuple[CategorySpec, ...]
    is_system: bool = False
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class PayeeSpec:
    """A payee the sample budget creates.

    No `tags`: tags on payees are retired, and the three specs that carried
    Subscription pointed at a `Streaming` category already tagged Subscription
    — a second copy of the fact, which the report never read.
    """

    name: str
    default_category: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class SplitLine:
    category: str
    amount: Decimal
    memo: str | None = None


@dataclass(frozen=True)
class MonthlyTxn:
    """One transaction per month on a fixed day. The amount is picked by
    calendar month number, so a 12-entry list yields a stable seasonal
    pattern (e.g. high electric bills every winter).

    When `splits` is non-empty the transaction is a split: the line set is
    cycled by calendar month like `amounts`, and the parent amount is the
    sum of its lines (`amounts` is ignored)."""

    account: str
    payee: str
    category: str | None
    day: int
    amounts: tuple[Decimal, ...] = ()
    memo: str | None = None
    splits: tuple[tuple[SplitLine, ...], ...] = ()
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class WeeklyTxn:
    """Transactions on fixed weekdays (0=Monday). Amounts and payees cycle
    by occurrence index — deterministic jitter and alternating stores."""

    account: str
    payees: tuple[str, ...]
    category: str | None
    weekdays: tuple[int, ...]
    amounts: tuple[Decimal, ...]
    memo: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class OneOffTxn:
    when: RelDate
    account: str
    payee: str
    amount: Decimal
    category: str | None = None
    memo: str | None = None
    splits: tuple[SplitLine, ...] = ()
    #: `Transaction.created_via`. None — the generator's default, which the
    #: late-arrival rule reads as history — except on an anchored scenario's
    #: late event, written as a row typed in after the import.
    created_via: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class TransferSpec:
    """A recurring monthly transfer. A category is only allowed when exactly
    one side is off-budget (YNAB spending-transfer semantics) and lands on
    the on-budget leg."""

    from_account: str
    to_account: str
    day: int
    amount: Decimal
    category: str | None = None
    memo: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class OneOffTransfer:
    """A transfer on one date, rather than every month.

    `TransferSpec` is a recurring habit — the rent, the monthly card payment.
    A card scenario pays on the months it says and not on the others, and
    "pays every month except the current one" is not a habit, it is a story.
    Never carries a category. The card scenarios' transfers are on-budget on
    both sides; the one off-budget use is the vehicle sale, which demonstrates
    the uncategorized shape — money from an asset that is not savings arriving
    as income.
    """

    when: RelDate
    from_account: str
    to_account: str
    amount: Decimal
    memo: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class ExplicitAssignment:
    """An assignment stated outright, not derived from what a month spent.

    Every other assignment in the sample is inferred — fund the bill, top up
    the shortfall, sweep the remainder. That inference cannot reach a card's
    card's envelope at all: nothing can be *filed* to one, so its activity is
    always empty and the derived amount is always zero, which is why the
    sample had never assigned a cent to a card. Paying a card down is an
    intention, and intentions have to be said.
    """

    category: str
    when: RelDate
    amount: Decimal
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class ScheduledSpec:
    account: str
    amount: Decimal
    frequency: str
    day: int
    payee: str | None = None
    category: str | None = None
    second_day_of_month: int | None = None
    transfer_account: str | None = None
    memo: str | None = None
    # For yearly schedules: how many months ago the last occurrence happened
    # (anchors the cycle so next_occurrence lands mid-window, not a year out).
    last_occurrence_months_ago: int = 0
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class LiabilitySnapshotSpec:
    """A manual balance snapshot for an unmanaged liability."""

    when: RelDate
    balance: Decimal


@dataclass(frozen=True)
class LiabilitySpec:
    """A managed or unmanaged liability.

    Managed: linked_account is set, balance comes from account ledger.
    Unmanaged: balance and snapshots are set, no linked account.
    """

    name: str
    liability_type: str
    interest_rate: Decimal
    minimum_payment: Decimal
    linked_account: str | None = None
    balance: Decimal | None = None
    snapshots: tuple[LiabilitySnapshotSpec, ...] = ()
    origination: RelDate | None = None
    original_principal: Decimal | None = None
    term_months: int | None = None
    # Promotional financing: 0% until promo_end (negative months_ago = future)
    promo_end: RelDate | None = None
    promo_deferred_interest: bool = False
    tiers: tuple[str, ...] = BOTH_TIERS


@dataclass(frozen=True)
class BudgetFilterSpec:
    """A saved filter on the budget page's filter control.

    A budget with none of these demos an empty control. Tag-based ones matter
    most: the reports' scope control resolves a saved filter through the same
    `effective_category_ids` the budget page uses, so one saved here is one
    the Reports page can narrow by.
    """

    name: str
    tags: tuple[str, ...] = ()
    categories: tuple[str, ...] = ()
    tiers: tuple[str, ...] = BOTH_TIERS


#: Whose a wish is, as the spec names it: the budget's owner, the second
#: person on it, or None for the household's. Resolved to real accounts when
#: the budget is generated (`SampleBudgetGenerator._wish_owners`).
WishWhose = str | None
OWNER = "owner"
PARTNER = "partner"


@dataclass(frozen=True)
class WishSpec:
    """One wishlist item, wanted, bought or let go, dated back from the anchor.

    The wishlist is not part of the budget: an item only NAMES the envelope it
    would come out of, so nothing here moves money or shapes the register.
    """

    name: str
    vendor: str
    price: Decimal
    whose: WishWhose
    #: Days before the anchor it was added, and its cool-off's length; the
    #: cool-off ends `cooling_days` after it was added.
    added_days_ago: int
    cooling_days: int
    tags: tuple[str, ...] = ()
    #: The envelope it would come out of, by category name.
    envelope: str | None = None
    wait_reason: str | None = None
    #: Its owner's one priority. At most one per owner (the database's rule).
    priority: bool = False
    #: A price seen before the current one, entered by hand when it was added,
    #: so the list can show which way it moved ("was $429").
    earlier_price: Decimal | None = None
    #: Bought: days before the anchor, and what was paid.
    bought_days_ago: int | None = None
    paid: Decimal | None = None
    #: Let go: days before the anchor, and why.
    let_go_days_ago: int | None = None
    let_go_reason: str | None = None
    tiers: tuple[str, ...] = BOTH_TIERS

    @property
    def status(self) -> str:
        if self.bought_days_ago is not None:
            return "bought"
        if self.let_go_days_ago is not None:
            return "let_go"
        return "wanted"


@dataclass(frozen=True)
class TierConfig:
    """Per-tier window and TBA target overriding the spec defaults."""

    months_of_history: int
    tba_target: Decimal


@dataclass(frozen=True)
class SampleBudgetSpec:
    accounts: tuple[AccountSpec, ...]
    groups: tuple[GroupSpec, ...]
    payees: tuple[PayeeSpec, ...]
    monthly: tuple[MonthlyTxn, ...]
    weekly: tuple[WeeklyTxn, ...]
    one_offs: tuple[OneOffTxn, ...]
    transfers: tuple[TransferSpec, ...]
    scheduled: tuple[ScheduledSpec, ...]
    one_off_transfers: tuple[OneOffTransfer, ...] = ()
    explicit_assignments: tuple[ExplicitAssignment, ...] = ()
    #: The card shapes this budget demonstrates. Declared rather than
    #: inferred: the generator asserts each one lands exactly where its
    #: `expect` says, which is what replaced "the register may contain no card
    #: inflow at all" — a rule that was true and that forbade every
    #: interesting card from ever being shown.
    card_scenarios: tuple = ()
    liabilities: tuple[LiabilitySpec, ...] = ()
    # (name, color_slot) tags created beyond the seeded system tags
    custom_tags: tuple[tuple[str, str], ...] = ()
    #: Saved filters on the budget page, in the order they should read —
    #: `sort_order` is what pins the first few, so this order is the demo.
    filters: tuple[BudgetFilterSpec, ...] = ()
    #: Report ids starred into the Reports nav's Favorites row. Plain strings
    #: because which reports exist is a client fact — the server stores the
    #: list and does not interpret it (`services/report_favorites.py`).
    starred_reports: tuple[str, ...] = ()
    #: The wishlist: things wanted, bought after waiting, and let go.
    wishes: tuple[WishSpec, ...] = ()
    months_of_history: int = 12
    tba_target: Decimal = Decimal("150")
    # Per-tier overrides of months_of_history / tba_target
    tier_overrides: tuple[tuple[str, TierConfig], ...] = ()
    # Openings and other budget inflows are categorized here (system group)
    income_group: str = "Income"
    opening_income_category: str = "Other Income"
