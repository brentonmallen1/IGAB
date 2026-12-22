"""Shared category predicates — which envelopes a given surface may offer.

The counterpart to `txn_filters.py`, for categories rather than transactions.

Two of these answer "which envelopes may a surface offer", and conflating them
is the mistake the six client-side spellings made. They differ on system groups,
and the difference is load-bearing:

- `IS_ASSIGNABLE` — a picker may OFFER this envelope. System groups are
  excluded: the seeded system group holds Ready-to-Assign-shaped categories,
  and offering them in a move-money picker is offering to assign money to the
  place money comes from. Card envelopes are excluded too — the cards section
  is their only face.
- `IS_FUNDABLE` — money may ENTER this envelope. A different question, which is
  the whole reason it is a separate constant: a card's envelope is funded but
  never offered. Read by `assign_service` and by the money-moving endpoints.
- `IS_CATEGORIZABLE` — a transaction leg may be filed here. System groups stay
  IN, because the seeded system group is named `Income` (see
  `api/v1/budgets.py`) and income rows are filed into it. Excluding system
  groups here — which three of the six client spellings effectively did —
  would remove the only place a paycheque can go.

Both exclude archived categories. `IS_CATEGORIZABLE` also excludes categories
linked to an account or a liability: those are credit-card payment and debt
categories, whose activity is maintained by the transfer and the loan, not by
filing a row into them. `IS_FUNDABLE` keeps both — money really is budgeted
into a card's set-aside and into a debt envelope — while `IS_ASSIGNABLE` names
the card's envelope outright instead of leaning on its group being archived, which
was a coincidence rather than a rule.

**Why these are served rather than computed on the client.** `is_archived` is on
the category row, so it looks like the client has everything it needs. It does
not, twice over:

- `CategoryResponse` did not expose `linked_liability_id`, so the
  liability-binding screen could not express its own rule and offered
  categories another liability already owned.
- `CategoryRepository.get_all(include_archived=False)` filters the *category's*
  `is_archived`, not the *group's*, while `CategoryGroupRepository.get_all`
  filters the group's. So an archived group's categories arrive at the client
  while the group does not: they leaked into the pickers that build a
  system-group set from the group list, and silently vanished from the pickers
  that group by `!g.is_archived`.

Both flags read the group, which changes without the category row being
touched — the same reason `needs_category` cannot be a column.

`SPENDABLE` further down answers a different question — whose money can come
back on a credit card — and is deliberately not an offering rule; see its own
comment for why archived categories stay in it.
"""

from typing import Literal, get_args

from sqlalchemy import and_, case, func, literal, not_, or_, select, tuple_
from sqlalchemy.orm import aliased
from sqlalchemy.sql.elements import ColumnElement

from igab.db.models import Category, CategoryGroup, Tag, category_tags
from igab.domain.tag_implication import (
    EMERGENCY_FUND_KEY,
    IMPLICATION_PAIRS,
    SAVINGS_KEY,
    keys_counting_as,
)
from igab.services.card_payment import CARD_INTEREST_KEY

NOT_ARCHIVED = Category.is_archived == False  # noqa: E712
#: A category the arithmetic may still see. Soft-delete only: an *archived*
#: category is live — it still holds money and can still overspend.
LIVE_CATEGORY = Category.is_deleted == False  # noqa: E712

#: Does this category's group belong to the budget's system arrangement?
#: EXISTS rather than `category_group_id IN (subquery)`: `NULL IN (non-empty
#: set)` is UNKNOWN and `NOT UNKNOWN` is UNKNOWN, which would silently drop
#: rows from the negation. The same trap `TRANSFER_PAYEE` documents.
IN_SYSTEM_GROUP = (
    select(CategoryGroup.id)
    .where(
        CategoryGroup.id == Category.category_group_id,
        CategoryGroup.is_system == True,  # noqa: E712
    )
    .correlate(Category)
    .exists()
)

#: The group itself is archived. A category in an archived group is not offered
#: anywhere, whatever its own flag says.
IN_ARCHIVED_GROUP = (
    select(CategoryGroup.id)
    .where(
        CategoryGroup.id == Category.category_group_id,
        CategoryGroup.is_archived == True,  # noqa: E712
    )
    .correlate(Category)
    .exists()
)

#: A card's envelope, owned by the account rather than by the user.
#: The cards section is its only home: it is drawn there with liability
#: columns (Balance / Set aside / Uncovered), assigned there, and nothing
#: may be filed to it — `get_budget_summary` overwrites its balance from card
#: arithmetic, so a row filed here is money that leaves the budget silently.
LINKED_TO_CARD = Category.linked_account_id.isnot(None)

#: The budget's Interest & fees envelope (`card_payment.CARD_INTEREST_KEY`).
#: Two-valued on purpose: `system_key` is NULL on every other category, and
#: `NULL = 'card_interest'` is UNKNOWN, which a `not_()` would turn into a
#: silently dropped row.
IS_CARD_INTEREST_ENVELOPE = Category.system_key.is_not_distinct_from(CARD_INTEREST_KEY)

#: Drawn in the Credit cards section rather than the grid: a card's own
#: envelope, or the Interest & fees envelope beside them.
#:
#: The two are NOT the same kind of envelope, and nothing else here may treat
#: them as one. A card's envelope is card arithmetic — nothing is filed to it,
#: no picker offers it. Interest & fees is an ordinary spending envelope that
#: happens to live with the cards: filed to, offered, funded, able to go red.
#: So `IS_ASSIGNABLE`, `IS_CATEGORIZABLE` and `SPENDABLE` keep naming
#: `LINKED_TO_CARD`, and only placement reads this.
#:
#: Served (`Category.in_card_section`) so the budget page draws from the one
#: rule, and read here by `GROUP_IS_CARD_ONLY` and by the category reorder, so
#: the grid, its headers and the drag cannot disagree about a row.
CARD_SECTION_CATEGORY = or_(LINKED_TO_CARD, IS_CARD_INTEREST_ENVELOPE)

#: Maintained by something other than the user filing a row: a credit-card
#: card's envelope, or a debt category owned by a liability.
LINKED = or_(LINKED_TO_CARD, Category.linked_liability_id.isnot(None))

#: Archived in either sense. Written inline three times below, and the trap is
#: that only one of the two halves is obvious: a live category inside an
#: ARCHIVED GROUP is off the budget just as surely as an archived one, and a
#: rule that checks only `Category.is_archived` offers it anyway.
NOT_ARCHIVED_ANYWHERE = and_(NOT_ARCHIVED, not_(IN_ARCHIVED_GROUP))

#: **What a picker may OFFER.** Not where money may go — see `IS_FUNDABLE`.
#:
#: These were one rule, and the comment that lived here argued the conflation
#: was deliberate: that `LINKED_TO_CARD` stays in because "excluding it would
#: stop the auto-assign strategies from ever funding a card's paydown target,
#: which is the one thing that target is for". Measured against a card's envelope
#: built the way `ensure_payment_category` builds one, that was already false:
#: the envelope lived in an archived group, so `IN_ARCHIVED_GROUP` excluded it
#: anyway, `is_assignable` came back False, and `assign_service` — which
#: filters on exactly this flag — had never once funded a card target. The
#: rule was protecting an outcome it had already lost.
#:
#: So a card's envelope is excluded here outright. The cards section is its only
#: face, which is what `card_payment.py` says it is.
IS_ASSIGNABLE = and_(NOT_ARCHIVED_ANYWHERE, not_(IN_SYSTEM_GROUP), not_(LINKED_TO_CARD))

#: **Where money may ENTER.** A strictly different question from what a picker
#: offers, and keeping them apart is what lets a card's envelope be funded
#: without being listed.
#:
#: Income is out, always: money assigned to a system-group category would
#: neither reduce Ready to Assign nor ever come back out. Everything else the
#: user can still see is in, and so is a card's envelope, archived or not — a card
#: is paid down by assigning to it, and `assign_service` reads this so a
#: paydown target finally fills.
#:
#: **Direction matters, and only for entry.** Money may always LEAVE an
#: envelope — that is how a stranded balance in an archived one gets rescued —
#: so `budget_service` gates the source of a move on income alone and the
#: destination on this. The two used to be one check spelling one of these
#: three terms, under a comment claiming it was "the same rule" as
#: `IS_ASSIGNABLE`.
IS_FUNDABLE = and_(
    not_(IN_SYSTEM_GROUP),
    or_(NOT_ARCHIVED_ANYWHERE, LINKED_TO_CARD),
)

#: A transaction leg may be filed here. System groups stay in — that is where
#: income goes.
IS_CATEGORIZABLE = and_(NOT_ARCHIVED_ANYWHERE, not_(LINKED))

#: A stored pointer — a payee's default, the interest envelope — may be
#: followed to file a new row: categorizable AND still alive. Liveness is
#: here and not in `IS_CATEGORIZABLE` because a hand-picked id is checked
#: for existence elsewhere (`require_in_budget`), while a stored one can
#: outlive the envelope it names. `services/filing.may_be_filed_to` asks it
#: of one id; `PayeeRepository.filable_default_category` asks it in the
#: same query that reads the default.
MAY_BE_FILED_TO = and_(IS_CATEGORIZABLE, LIVE_CATEGORY)

#: A category whose own money can come back on a card: the envelopes
#: `sum_credit_outflows_by_category` releases against, and so exactly the set
#: whose complement is an inflow the budget has no claim on
#: (`txn_filters.UNCLAIMED_CARD_ROW`). **Both sides read this constant.**
#:
#: Not an offering rule, so archived is not in it: an archived envelope still holds
#: money and its spending still reserves against a card. `LINKED_TO_CARD` is
#: out because a card's own set-aside is maintained by the arithmetic rather
#: than by a row filed to it — but `linked_liability_id` stays IN, because a
#: debt envelope is an ordinary spending envelope to this question.
#: `IN_SYSTEM_GROUP` is out because income is not a category's money coming
#: back; it is money arriving.
#:
#: Written out separately, this and its complement stopped being complements
#: twice. First over transfers: one side required `NON_TRANSFER` while the
#: other required a *cash* counterpart, so a card paid off from an off-budget
#: account fell into no term and the reserve identity read the whole set-aside
#: as drift. Then over income: the complement was spelled `category_id IS
#: NULL`, so a rewards credit filed to Ready to Assign reduced a card's balance
#: and reached no term at all — permanent, invisible, growing with every such
#: row ("The Watchman's Arithmetic").
SPENDABLE = and_(LIVE_CATEGORY, not_(LINKED_TO_CARD), not_(IN_SYSTEM_GROUP))

#: The two envelope rules the reports ask with. They differ by one term, on
#: purpose, and the difference is stated here because it was previously
#: unstated and had drifted ten ways across ten queries.
#:
#: `report_service` wrote these out by hand at ten call sites and no two
#: clusters agreed. Five queries over assignments: four excluded categories
#: under a soft-deleted group, one did not. Five over spending rows: one
#: excluded them, four did not. So `budget_vs_actual` and `cumulative_variance`
#: gave different answers about the same assignments, and `plan_vs_reality`
#: and `spending_grouped` about the same spending. That is a budgeting app
#: contradicting itself, which is the failure this module exists to prevent.
#:
#: **Neither excludes a soft-deleted GROUP.** A live category under a deleted
#: group is a real, reachable state — `UNDER_DELETED_GROUP` below is the check
#: that reports it — and `get_budget_summary` counts it, because
#: `CategoryRepository.get_all` filters the category's `is_deleted` and not the
#: group's. A report that drops it disagrees with the budget page it reports
#: on, silently and in the shrinking direction. The anomaly gets named by the
#: integrity check and repaired; it does not get hidden by the reports.
#:
#: The one term that differs is the category's own liveness:
#:
#: - **`BUDGETED_ENVELOPE`** — where the budget PLANS money. Excludes a deleted
#:   category, because `get_budget_summary` does, and a plan-vs-actual report
#:   whose plan disagrees with the budget grid is worse than no report.
#: - **`SPENT_ENVELOPE`** — where money WAS spent. Keeps a deleted category:
#:   the money moved, and deleting the envelope afterwards does not unspend it.
#:   Under-reporting spending is the dangerous direction for this app.
#:
#: On the happy path the two agree, which is why the divergence went unnoticed:
#: `CategoryService.delete_categories` calls `_clear_assignments` and
#: `_retarget_transactions`, so a deleted category is left holding neither. The
#: gap opens only on rows an older delete path or an import left behind — and
#: those are exactly the rows a person would notice missing from a total.
#: Pinned by `test_report_envelope_rules.py`, which fails if the gap widens.
#:
#: **The plan family also leaves out a card's envelope, on both sides**
#: (`PLANNED_ENVELOPE`). Its assignments are paydown — `get_budget_summary`
#: overwrites its balance from card arithmetic and nothing may be filed to it —
#: so there is no spending for them to be measured against. Counted as a plan,
#: every card read as an envelope assigned and never spent: a phantom
#: underspend on Budget vs Actual and a Variance line that climbed with every
#: paydown. `SPENT_ENVELOPE` keeps it, because a row an older import filed
#: there still moved money, and the spending reports must not under-report.
#: So within the plan family the one-term divergence (liveness) still holds —
#: `BUDGETED_ENVELOPE` is `PLANNED_ENVELOPE` plus `LIVE_CATEGORY`, by
#: construction.
SPENT_ENVELOPE = not_(IN_SYSTEM_GROUP)
PLANNED_ENVELOPE = and_(SPENT_ENVELOPE, not_(LINKED_TO_CARD))
BUDGETED_ENVELOPE = and_(LIVE_CATEGORY, PLANNED_ENVELOPE)

#: A group holding nothing but card-section envelopes (`CARD_SECTION_CATEGORY`
#: — the cards' own, and Interest & fees). The budget grid never draws it —
#: every one of its rows belongs to the cards section — so "Credit Card
#: Payments" appears as no header at all, even where archived groups are
#: deliberately shown.
#:
#: Served (`CategoryGroupResponse.is_card_only`) rather than derived on the
#: client, and read by `CategoryGroupRepository.reorder` as well, because the
#: two had drifted: the grid dropped card-only groups while the reorder rule
#: allowed omitting only archived or system ones, so dragging a group was refused
#: on any budget that had one. The client also *could not* compute it — its
#: category list filters archived categories, so a group whose only non-card row
#: is archived reads as card-only there and not here. This side is right.
#:
#: An empty group is NOT card-only: a group the user just made still needs its
#: header to drop things into.
GROUP_IS_CARD_ONLY = and_(
    select(Category.id)
    .where(Category.category_group_id == CategoryGroup.id, LIVE_CATEGORY)
    .correlate(CategoryGroup)
    .exists(),
    not_(
        select(Category.id)
        .where(
            Category.category_group_id == CategoryGroup.id,
            LIVE_CATEGORY,
            not_(CARD_SECTION_CATEGORY),
        )
        .correlate(CategoryGroup)
        .exists()
    ),
)

#: How many of this group's live categories are archived.
#:
#: The budget grid draws no archived category, so a group holding nothing else
#: draws as an empty header — and every surface that acts on the group
#: disagrees with what the page shows. Deleting one is refused-looking ("these
#: categories go too", naming envelopes that are nowhere on screen); archiving
#: it can be refused outright by an archived envelope's own balance. The grid
#: said the group was empty; it was not, and there was no way to find that out
#: from the grid.
#:
#: Served (`CategoryGroupResponse.archived_category_count`) for the reason
#: `GROUP_IS_CARD_ONLY` is: the client's category list filters archived rows,
#: so it is missing the input and cannot count them. A second request for the
#: whole archived listing would be a second answer to the same question.
#:
#: Counts LIVE rows only — a soft-deleted category is gone, not hidden — and
#: says nothing about the group's own `is_archived`, which is a separate fact
#: the response already carries.
GROUP_ARCHIVED_CATEGORY_COUNT = (
    select(func.count(Category.id))
    .where(
        Category.category_group_id == CategoryGroup.id,
        LIVE_CATEGORY,
        Category.is_archived == True,  # noqa: E712
    )
    .correlate(CategoryGroup)
    .scalar_subquery()
)


#: The category is live but its group is soft-deleted: gone from the grid
#: (which renders only the groups it was given) yet still in the budget
#: summary's arithmetic. The integrity check reports these and the repair
#: endpoint counts them — this expression is the one statement of that rule;
#: it was found written out twice, both copies new in the same PR.
UNDER_DELETED_GROUP = (
    select(CategoryGroup.id)
    .where(
        CategoryGroup.id == Category.category_group_id,
        CategoryGroup.is_deleted == True,  # noqa: E712
    )
    .correlate(Category)
    .exists()
)


def tagged_category_ids(*system_keys: str):
    """Ids of the categories carrying any live tag with one of these system
    keys — the one spelling of "which categories are tagged X".

    `txn_filters.category_tagged` reads it per transaction row, and the
    Savings report's drains per move; per category it is read through
    `carries_system_tag`, which leaves a deleted category out. It was written
    four times, and two of the copies were edited identically in the same PR —
    the drift was only a matter of time.

    Not budget-scoped: tags belong to a budget and so do the categories they
    are applied to, so a caller scopes by the category (or the row) it asks
    about.
    """
    tag_ids = select(Tag.id).where(
        Tag.system_key.in_(system_keys),
        Tag.is_deleted == False,  # noqa: E712
    )
    return select(category_tags.c.category_id).where(category_tags.c.tag_id.in_(tag_ids))


def carries_system_tag(*system_keys: str) -> ColumnElement[bool]:
    """A category that counts as tagged: live, and carrying any of these system
    tags. The one answer to "which categories are tagged X" asked of
    categories — the ids (`TagRepository.get_category_ids_by_system_keys`),
    the necessity family's "has the household chosen anything", the essential
    seed list, and `IS_SINKING_FUND`.

    **A deleted category does not count.** A tag outlives the category it was
    on, and the three readers that asked this disagreed about that: only the
    Dispensable report's count left the deleted one out, so the subscription
    summary counted it among the tagged, and a budget whose only Essential
    envelope was deleted read as tagged, with a cost of living of 0.00.

    A row that HAPPENED in a since-deleted envelope is another question,
    answered by `tagged_category_ids` alone: `txn_filters.category_tagged`
    over transactions, the Savings report's drains over moves.
    """
    return and_(LIVE_CATEGORY, Category.id.in_(tagged_category_ids(*system_keys)))


# ─── A tag's checklist ───────────────────────────────────────────────────────
#
# Settings → Tags → "N categories", and the emergency-fund picker's Envelopes:
# every category one tag could be on (`services/tag_membership.py`). The
# listing, the save's "may this be tagged" check and the count beside the tag
# all read these, so the number a person clicks is the number of ticks they
# then see.

#: A category a tag may be reviewed on, archived or not: live, in a live group,
#: and not income — income does not hold envelope money, so classifying its
#: spending is meaningless. Whether an archived one is listed is
#: `on_tag_checklist`'s to say.
TAGGABLE = and_(LIVE_CATEGORY, not_(UNDER_DELETED_GROUP), not_(IN_SYSTEM_GROUP))


def carries_tag(tag_id) -> ColumnElement[bool]:
    """Carries this tag itself — not through another tag that implies it.

    `tag_id` is a value, or `Tag.id` inside a query over tags — correlated
    explicitly, because the count nests this a level below the tag row and
    auto-correlation stops at the nearest enclosing SELECT."""
    return Category.id.in_(
        select(category_tags.c.category_id)
        .where(category_tags.c.tag_id == tag_id)
        .correlate_except(category_tags)
    )


def on_tag_checklist(tag_id) -> ColumnElement[bool]:
    """On this tag's checklist: taggable, and on the budget — archived in
    neither sense (`NOT_ARCHIVED_ANYWHERE`) — unless it carries the tag.

    The listing was the one category source that skipped the archived rule, so
    every envelope the household had put away was offered for tagging. The
    exception is `IS_FUNDABLE`'s shape: an archived category still carrying
    the tag stays listed, because a tag still moves reports from an archived
    envelope (its money is live), and the checklist is where it gets taken
    off.

    `tag_id=None` asks for no tag's exception: what the import review may
    propose a new tag on."""
    if tag_id is None:
        return and_(TAGGABLE, NOT_ARCHIVED_ANYWHERE)
    return and_(TAGGABLE, or_(NOT_ARCHIVED_ANYWHERE, carries_tag(tag_id)))


_IMPLIER = aliased(Tag, name="implier")


def implying_tag_name(system_key):
    """The name of a live tag on this category that implies `system_key`
    (`domain.tag_implication`), or NULL when it carries none — "counted through
    Essential" on the Cost of living checklist.

    A scalar subquery over the category row. `system_key` is a value, or
    `Tag.system_key` inside a query over tags; a user tag (no key) is implied
    by nothing. The first such tag by name, should a key ever gain two
    impliers."""
    return (
        select(_IMPLIER.name)
        .join(category_tags, category_tags.c.tag_id == _IMPLIER.id)
        .where(
            category_tags.c.category_id == Category.id,
            _IMPLIER.is_deleted == False,  # noqa: E712
            tuple_(_IMPLIER.system_key, system_key).in_(IMPLICATION_PAIRS),
        )
        .order_by(_IMPLIER.name)
        .limit(1)
        .correlate(Category, Tag)
        .scalar_subquery()
    )


def ticked_on_checklist(tag_id, system_key) -> ColumnElement[bool]:
    """Drawn ticked on the tag's checklist: carries it, or carries a tag that
    implies it. What the "N categories" count counts, over `on_tag_checklist`
    rows; the checklist serves the two halves apart (`member`, `implied_by`)
    because only the first is the household's to untick."""
    return or_(carries_tag(tag_id), implying_tag_name(system_key).isnot(None))


# ─── Savings categories ──────────────────────────────────────────────────────
#
# How a category's money counts as saved, stated once. The classifier's rule 2
# (`domain/activity_class.py`), the plan reports' savings exception, the
# served `Category.savings_role` and the Savings report all read these — a
# second spelling of "which envelopes are savings, and how" is exactly how a
# savings rate and the report beside it come to disagree.

#: Either tag makes a category a savings category: Savings, and Emergency fund,
#: which implies it (`domain.tag_implication` — the keys live there, with the
#: relation). Asking the household to apply both would let the two drift.
SAVINGS_CATEGORY_KEYS: tuple[str, ...] = keys_counting_as(SAVINGS_KEY)

#: The two stored choices (`Category.savings_mode`), spelled once: the schema
#: types, the constants below and the model's check constraint read this.
SavingsMode = Literal["sent_out", "kept_here"]
SAVINGS_SENT_OUT_MODE, SAVINGS_KEPT_HERE_MODE = get_args(SavingsMode)
#: What `SAVINGS_ROLE` serves: a mode, or 'none' for a category that is not a
#: savings category.
SavingsRole = Literal["none"] | SavingsMode
SAVINGS_ROLE_NONE = "none"

#: Carries a live Savings or Emergency fund tag. `Category.id` is NOT NULL, so
#: the IN is two-valued and safe under negation. A budget with no Emergency fund
#: tag row simply matches on Savings alone.
IS_SAVINGS_CATEGORY = Category.id.in_(tagged_category_ids(*SAVINGS_CATEGORY_KEYS))

#: Carries a live Emergency fund tag — the default half of `SAVINGS_ROLE` and
#: the category half of `IN_EMERGENCY_FUND`.
TAGGED_EMERGENCY_FUND = Category.id.in_(tagged_category_ids(EMERGENCY_FUND_KEY))

#: How this category's money counts as saved: 'none' for a category that is not
#: a savings category, otherwise the stored `savings_mode`, and with no stored
#: choice the tag's default — kept here for an Emergency fund, sent out for
#: Savings (what the Savings tag always meant, so no existing figure moves).
#:
#: A stored mode on an untagged category is kept and ignored: it serves 'none',
#: and re-tagging brings the household's choice back. Served as
#: `Category.savings_role` rather than stored, because tags change without the
#: category row changing.
SAVINGS_ROLE = case(
    (not_(IS_SAVINGS_CATEGORY), literal(SAVINGS_ROLE_NONE)),
    else_=func.coalesce(
        Category.savings_mode,
        case(
            (TAGGED_EMERGENCY_FUND, literal(SAVINGS_KEPT_HERE_MODE)),
            else_=literal(SAVINGS_SENT_OUT_MODE),
        ),
    ),
)

#: A savings category whose outflows count as saved — rule 2 of the classifier.
#: Never NULL: every arm of `SAVINGS_ROLE` is a literal or coalesced to one.
SAVINGS_SENT_OUT = SAVINGS_ROLE == SAVINGS_SENT_OUT_MODE

#: An envelope whose balance is savings. Live, because a deleted envelope holds
#: nothing; archived stays IN, because an archived envelope still holds money.
#: Not a system (income) group and not a card's set-aside, whose balances are
#: not the household's to call saved.
_SAVINGS_ENVELOPE = and_(LIVE_CATEGORY, not_(IN_SYSTEM_GROUP), not_(LINKED_TO_CARD))
HOLDS_SAVINGS = and_(SAVINGS_ROLE == SAVINGS_KEPT_HERE_MODE, _SAVINGS_ENVELOPE)

#: A sent-out savings envelope — the same envelope terms as `HOLDS_SAVINGS`. Its
#: Available is money on the way to savings: it counts as saved when it leaves
#: (rule 2), so the Savings report shows the balance beside Saved and never in
#: it — adding it would count the same dollars again the day they are sent.
SENDS_SAVINGS = and_(SAVINGS_SENT_OUT, _SAVINGS_ENVELOPE)

#: An envelope whose Available is part of the emergency fund
#: (`services/emergency_fund.py`). Chosen by the tag and nothing else — never a
#: name, never an account type. Whatever its savings mode: the mode decides how
#: the savings RATE counts the envelope, and a sent-out envelope's not-yet-sent
#: balance is still money set aside. Live, archived included, not income and
#: not a card's set-aside — the same envelope terms as `HOLDS_SAVINGS`.
IN_EMERGENCY_FUND = and_(TAGGED_EMERGENCY_FUND, _SAVINGS_ENVELOPE)


# ─── Sinking funds ───────────────────────────────────────────────────────────

#: The system tag for money set aside for a known, irregular bill — a sinking
#: fund. Never savings and never the emergency fund.
SINKING_FUND_KEY = "long_term_expense"

#: A live category tagged Long-term expense that is NOT a savings category. The
#: essentials figures spread its bills over twelve months
#: (`guide.concepts.essentials_at`). A category tagged both is not a
#: sinking fund: no silent precedence between the two tags — its outflows count
#: as saved or held, which is not a bill to spread, and the inspector says so.
IS_SINKING_FUND = and_(carries_system_tag(SINKING_FUND_KEY), not_(IS_SAVINGS_CATEGORY))
