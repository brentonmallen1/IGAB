"""Shared transaction-filter predicates encoding the money-aggregation rules.

Two query shapes exist and must never be mixed up:

- PARENT_ROW: rows that carry account-balance meaning. A split parent's amount
  equals the sum of its children, so account/cash-flow sums use parent rows
  (split children would double-count).
- LEAF: rows that carry category meaning. Categories live on split children
  and plain transactions; split parents have no category. Category-keyed sums
  use leaf rows (a parent row would hide every split's category activity).

POSTED excludes pending bank transactions from every money aggregate: pending
amounts are provisional (auth holds change at posting), so money moves exactly
once — when the transaction posts. This mirrors AccountRepository.get_balance.
"""

import re
import uuid
from collections.abc import Callable, Collection, Mapping, Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Literal, Protocol

from sqlalchemy import (
    Boolean,
    Date,
    Select,
    String,
    and_,
    case,
    cast,
    exists,
    false,
    func,
    inspect,
    literal_column,
    not_,
    or_,
    select,
    true,
    tuple_,
)
from sqlalchemy.orm import InstrumentedAttribute, aliased
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.sql.util import ClauseAdapter

from igab.db.models import (
    Account,
    Category,
    ImportAnchor,
    Payee,
    Transaction,
    TransactionAttachment,
    TransactionMatch,
)
from igab.domain.account_types import CASH_ACCOUNT_TYPE_KEYS
from igab.domain.dates import add_months, month_start
from igab.domain.enums import ScheduleFrequency
from igab.domain.import_identity import YNAB_ORIGIN
from igab.domain.payee_names import BALANCE_ADJUSTMENT_PAYEES, STARTING_BALANCE_PAYEE
from igab.repositories.category_filters import (
    IN_SYSTEM_GROUP,
    IS_SINKING_FUND,
    PLANNED_ENVELOPE,
    SPENDABLE,
    tagged_category_ids,
)
from igab.repositories.import_anchor_repo import ANCHOR_IN_FORCE

NOT_DELETED = Transaction.is_deleted == False  # noqa: E712
POSTED = Transaction.cleared != "pending"
LEAF = Transaction.is_split == False  # noqa: E712
PARENT_ROW = Transaction.parent_transaction_id.is_(None)

#: Rows that carry account-balance meaning. Composed rather than respelled:
#: every balance sum in the app wants exactly these three, and spelling them
#: by hand is how `get_balance` and the guide's `_account_balance` came to
#: disagree about whether a pending auth hold is money.
BALANCE_ROW = and_(NOT_DELETED, PARENT_ROW, POSTED)

#: The provisional counterpart of BALANCE_ROW: authorised by the bank, not
#: posted. Written as the complement of POSTED rather than as a second
#: `cleared == "pending"` so the two can never drift apart.
#:
#: Deliberately DISJOINT from BALANCE_ROW, not a subset — pending money is in
#: no money aggregate at all (see the module docstring), so a sum over these
#: rows is never a term in `balance = cleared + uncleared`. It answers the one
#: question the partition cannot: how much is about to move.
PENDING_ROW = and_(NOT_DELETED, PARENT_ROW, not_(POSTED))

#: The bank has confirmed this row. Implies POSTED — 'pending' is not in the
#: set — but the two are kept separate because they answer different
#: questions: POSTED is "has this moved", CLEARED is "has the bank agreed".
CLEARED = Transaction.cleared.in_(("cleared", "reconciled"))

#: Everything a reconcile still has to look at.
#:
#: `reconciled` is a terminal value of the same column, not a flag beside it,
#: so "not yet reconciled" is its complement and nothing else: a pending row,
#: an uncleared one, and a cleared one the bank has agreed to but the person
#: has not signed off are all equally unreconciled.
#:
#: Deliberately NOT the complement of CLEARED. `is: cleared` means the
#: `cleared` value exactly and so happens to exclude reconciled rows, which
#: is a per-value equality rather than a statement about reconciliation —
#: reading it as one would leave pending and uncleared rows out of the answer
#: to "what is left to do", which is the whole question.
NOT_RECONCILED = Transaction.cleared != "reconciled"

#: Bank-identity states of a row, for the sync's candidate search.
#:
#: BANK_UNLINKED — no bank id at all: a YNAB/CSV import or a hand-typed row.
#:
#: PROVISIONALLY_LINKED — carries a bank id, but the bank has not posted
#: against it yet (`bank_posted_date` is NULL): either a pending row the sync
#: created, or a user row matched while the bank record was still an auth
#: hold. A bank that re-identifies the record at posting reports a "new"
#: posted record whose only existing counterpart is one of these — so a
#: posted feed record may claim them (same amount, the usual date rules); a
#: pending feed record never may.
#:
#: The `cleared` guard is load-bearing. Rows linked before `bank_posted_date`
#: existed are `cleared` with a NULL posted date; without the guard every one
#: of them could absorb a foreign same-amount bank id — on the WIDE date
#: window this set is offered under. A row the user cleared ahead of the bank
#: (CLEARED_AHEAD_OF_BANK below) is excluded for the same reason and loses
#: nothing by it: when the bank retires its id at posting, `orphaned_link`
#: offers the row on the tight window, which is where a re-identified posting
#: belongs anyway.
BANK_UNLINKED = Transaction.sync_id.is_(None)
PROVISIONALLY_LINKED = and_(
    Transaction.sync_id.isnot(None),
    Transaction.bank_posted_date.is_(None),
    Transaction.cleared.in_(("pending", "uncleared")),
)


#: The app's own projection of a loan's interest charge for a month
#: (`Transaction.projected_interest_month`; `services/projected_interest.py`
#: writes it). Live only — a deleted row carrying the month is a tombstone,
#: the person's "no" to that month, and is no money at all.
#:
#: Written `uncleared`, so it counts in the balance and net worth like any
#: entered row and stays out of everything that means "the bank agrees":
#: the cleared balance, reconcile, drift and the anchor ledger.
PROJECTED_INTEREST_ROW = and_(NOT_DELETED, Transaction.projected_interest_month.isnot(None))

#: A row that may be offered as "the same transaction as" another: live, a
#: parent row — a split line is part of its parent's transaction, never one of
#: its own — and not a projection. Where every dedup and match candidate query
#: starts (the sync's and the CSV import's ladder, the review-queue matcher,
#: the duplicate scan, the register's "similar transactions"); each adds its
#: own state rule on top. Four queries used to spell these conditions by hand.
#:
#: Projections are left out because the lender's real interest row is what
#: REPLACES one: with equal cents and a nearby date it would otherwise be
#: matched onto the projection — merged into the app's guess, which would
#: then never be retired, and the lender's row never seen. A projection is
#: retired by the ledger rule (`LENDER_INTEREST_ROW`), never matched.
MATCHABLE_ROW = and_(NOT_DELETED, PARENT_ROW, Transaction.projected_interest_month.is_(None))


#: Money leaving an account: a row a purchase could have been paid with. The
#: wishlist's register link offers only these.
OUTFLOW_ROW = Transaction.amount < 0


def on_alias(predicate: ColumnElement[bool], alias: Any) -> ColumnElement[bool]:
    """A predicate from this module, over an alias of Transaction — the other
    side of a pair query — so that query never respells it for its second
    table."""
    return ClauseAdapter(inspect(alias).selectable).traverse(predicate)


#: Rows carrying a bank id the bank has NOT posted against, which are
#: nonetheless counted as confirmed money (`cleared` or `reconciled`).
#:
#: This is what "I can see it on the bank's website, the feed is behind"
#: looks like in the table, and it is the whole of the gap it opens between
#: the ledger's cleared balance and the bank's reported one — the bank
#: excludes these, the ledger includes them. `domain.bank_balance` subtracts
#: the sum so that gap stops being reported as missing rows.
#:
#: `sync_id IS NOT NULL` is what keeps this honest. A hand-typed cleared row
#: is also money the bank may not have posted, but it is indistinguishable
#: from any other old cleared row; only a row the feed itself linked can be
#: said, on the bank's own evidence, to be unposted.
CLEARED_AHEAD_OF_BANK = and_(
    Transaction.sync_id.isnot(None),
    Transaction.bank_posted_date.is_(None),
    Transaction.cleared.in_(("cleared", "reconciled")),
)


#: How far apart two *bank* postings may be and still be the same transaction
#: re-identified. Tight on purpose, and nothing like the window used for rows
#: a person typed: both sides of this comparison are the same bank's own
#: posting date for the same purchase, so a re-issued id keeps the date it
#: had. A recurring charge — the same coffee, the same amount, every week —
#: is the case this protects. With a ten-day window, a genuinely missing row
#: reached back and claimed last week's identical charge, queued the pair for
#: review, and consumed it; the next feed row then found its own twin taken
#: and claimed the week before that. Four duplicates of reconciled rows, in
#: one run, from one button.
ADOPTION_DATE_WINDOW_DAYS = 2


#: The day the bank put on a row: its posting date when it has one, else the
#: row's own date. What a feed window is compared against — the bridge filters
#: by posting, so a row is "inside the window" by this date, not the ledger's.
BANK_DATE = func.coalesce(Transaction.bank_posted_date, Transaction.date)


def orphaned_link(feed_sync_ids: Collection[str], since: date, feed_date: date):
    """Rows carrying a bank id the bank was asked about and did not report.

    Two conditions, and the second is what makes the first safe:

    - the row's id is absent from the feed's ids for its account, and
    - the row falls inside the window the feed was fetched for — by the
      bank's own posting date when it has one, otherwise the row's date.

    A bank that re-links an account re-issues every transaction id, so the
    account's whole history comes back under names the register has never
    seen. Those rows are not `BANK_UNLINKED` (they hold the retired id) and
    not `PROVISIONALLY_LINKED` (they posted long ago), so without this the
    candidate search returns nothing and every feed row is written as a
    duplicate — 277 twins of reconciled transactions, once.

    The `since` bound is the difference between "the bank no longer reports
    this id" and "the bank was not asked": a row outside the fetched window
    is not evidence of anything. `feed_date` is the second, tighter bound —
    see ADOPTION_DATE_WINDOW_DAYS. Both sides carry the same bank's posting
    date, so a re-identified row sits on the same day, not near it.

    This used to be gated per account, on every stored id being absent from
    the feed at once. That gate failed the first time it was needed twice:
    after a partial catch-up the account held both retired and current ids,
    so it no longer looked re-identified, and its remaining history was
    invisible again.
    """
    posted = BANK_DATE
    return and_(
        Transaction.sync_id.isnot(None),
        Transaction.sync_id.notin_(list(feed_sync_ids)),
        posted >= since,
        posted.between(
            feed_date - timedelta(days=ADOPTION_DATE_WINDOW_DAYS),
            feed_date + timedelta(days=ADOPTION_DATE_WINDOW_DAYS),
        ),
    )


#: A row the bank sync itself wrote: the bank's copy of a transaction, as
#: opposed to a row a person typed, a file import, a schedule or the AI. By
#: origin rather than by link, on purpose — a person's row that the sync
#: matched carries `sync_id` and `sync_source` too, and it is not the bank's
#: copy of anything: it is the row the bank's copy was folded into.
SYNC_WRITTEN = Transaction.created_via == "sync"

#: The bank's copy still standing as a row of its own — what a row entered
#: AFTER it may turn out to be the same transaction as
#: (`TransactionMatchingService.match_entered`). The mirror of the sync's
#: candidate pool: there the bank record arrives and looks for the person's
#: row; here the person's row arrives and the bank's is already in.
UNCLAIMED_BANK_ROW = and_(MATCHABLE_ROW, SYNC_WRITTEN)

#: The amount the bank put on a row: its own figure when the row keeps one,
#: else the row's. The SQL spelling of `FeedRecord.from_transaction`'s amount,
#: so a search for bank rows "of this amount" and the record the ladder is
#: then asked about cannot disagree on which amount that is.
BANK_AMOUNT = func.coalesce(Transaction.bank_amount, Transaction.amount)


def sync_created_pending(source: str):
    """A pending row the named feed itself wrote. Never a user row: only
    the sync sets `pending`, and it always stamps its source."""
    return and_(
        Transaction.cleared == "pending",
        Transaction.sync_source == source,
        Transaction.sync_id.isnot(None),
    )


#: A row the person entered, matched while the bank record was still an auth
#: hold: `uncleared`, carrying the hold's id, nothing posted against it.
#:
#: `uncleared` only — a row the person marked cleared is done as far as they
#: are concerned, and pre-`bank_posted_date` legacy rows are `cleared`, so a
#: sweep built on this can never unlink one of them.
#:
#: Also what the register serves as `bank_pending` (`Transaction.bank_pending`).
#: The state is real and it used to be drawn as two contradictions at once:
#: the link icon said "matched to your bank" and the cleared column said "not
#: yet confirmed by the bank". It is a state, not a `cleared` value, on
#: purpose: a stored `pending` on a person's row is what the hold sweep
#: deletes and what every balance leaves out, and their entry is money they
#: have spent whether or not the bank has finished saying so.
USER_ROW_ON_HOLD = and_(PROVISIONALLY_LINKED, Transaction.cleared == "uncleared")


def user_row_linked_to_hold(source: str):
    """`USER_ROW_ON_HOLD` for one feed's holds — what that feed's sync judges
    by absence."""
    return and_(USER_ROW_ON_HOLD, Transaction.sync_source == source)


def linked_to_a_hold(source: str):
    """Every row whose only bank link is to a record the bank has not posted:
    a pending row the sync wrote, or a person's row matched to a hold.

    These are the rows a sync judges by absence (`simplefin_service`), so the
    fetch window must reach back to the oldest of them
    (`domain.sync_window.live_window`) — a row the window does not cover is
    never judged at all.
    """
    return or_(sync_created_pending(source), user_row_linked_to_hold(source))


def posted_bank_link(source: str):
    """A row carrying the id of a bank record the bank has posted.

    The complement of PROVISIONALLY_LINKED among linked rows, so a row the
    person cleared ahead of the bank, and a legacy row linked before
    `bank_posted_date` existed, both count — each holds an id the bank once
    reported as settled. When such an id stops appearing inside a window
    that covers its date, the row is reported and never removed: it may be
    reconciled, and a bank that briefly omits a row must not cost one.
    """
    return and_(
        Transaction.sync_id.isnot(None),
        Transaction.sync_source == source,
        not_(PROVISIONALLY_LINKED),
    )


def not_future(as_of: date):
    """Rows dated on or before `as_of`.

    A function, not a constant: a module-level `Transaction.date <= today()`
    would freeze the date at import time and quietly go stale in a
    long-running process.

    **This is deliberately NOT part of CLEARED, and the two callers of
    CLEARED differ by exactly this predicate.** They are asking different
    questions, and forcing them into agreement would break one of them:

    - The account header reports a partition — `balance`, `cleared_balance`
      and `uncleared_balance`, where the first is the sum of the other two.
      Applying a cutoff to only one term does not remove a future-dated
      cleared row from the header; it relabels it as *uncleared*, which is a
      worse answer than the one it replaced. Applying it to all three hides
      a transaction the register plainly shows.
    - Reconciliation asks what today's bank statement should say, and a
      statement cannot reflect what has not happened. `get_status` therefore
      adds this cutoff, and `finish()` sizes its adjustment against the
      result — so the adjustment is correct even while the header differs.
    - Ready to Assign is a statement about a month:
      `AccountRepository.sum_on_budget_balance` bounds the budget's cash to
      the viewed month's end, as category activity already is, so a row
      dated next month cannot lower this month's figure before it reaches
      any envelope.

    The divergence is bounded to exactly the future-dated cleared rows, and
    is pinned by a test. Do not "fix" it into agreement.
    """
    return Transaction.date <= as_of


def awaiting_reconcile(as_of: date) -> ColumnElement[bool]:
    """Rows a reconcile started today would still have something to do with:
    posted, not yet reconciled, and not dated in the future.

    What the account header counts to decide whether Reconcile has any work
    (`AccountRepository.attention_counts_for`), and the partition
    `ReconciliationService.get_status` reports its uncleared half of.

    **Deliberately narrower than the register's `is: unreconciled`
    (NOT_RECONCILED alone), by exactly two sets:**

    - a pending hold — the bank has not posted it, so no statement carries it
      and a reconcile can neither tick it nor sign it off;
    - a future-dated row — a statement cannot reflect what has not happened
      (`not_future`).

    Both are rows the register rightly lists as unreconciled and a reconcile
    rightly cannot touch. Pinned by
    `test_pending_and_future_rows_are_the_gap_from_the_register_filter`.
    """
    return and_(BALANCE_ROW, NOT_RECONCILED, not_future(as_of))


def may_be_one_bank_record(a, b) -> ColumnElement[bool]:
    """Could these two rows still be one bank transaction? Not once each
    answers to a bank id of its own: that is two transactions, and
    `domain.merging` refuses to merge them.

    Every reader of a pending review pair asks this, or they disagree about
    what is open: with only the queue asking, a pair it no longer showed still
    blocked the account's reconcile, with nothing on screen to answer.
    """
    return or_(a.sync_id.is_(None), b.sync_id.is_(None))


_BANK_COPY = aliased(Transaction)

#: The person's own row in a pending review pair. The feed posted a row the
#: matcher could not confidently call the same purchase, so the bank's copy
#: was written beside this one and the pair queued for an answer
#: (`simplefin_service._import_for_review`, `_queue_reidentified_review`, the
#: matching service's own queue). Accepting merges the two into one row with
#: the bank's amount, cleared; rejecting keeps both.
#:
#: While the question is open, a CLEARED row here is money the cleared ledger
#: counts twice — once as this row, once as the bank's copy — and the bank
#: counts once.
#:
#: **The person's side, not the bank's, and that is load-bearing.** Leaving
#: out the bank's copy instead agrees with this only when the person's row is
#: cleared and the amounts match. A pair against a row not yet cleared — the
#: usual state of last week's hand-typed entries — is counted once already,
#: by the bank's copy; dropping that copy sized a first-sync anchor too large
#: by exactly the row that accepting the merge then put back. And where the
#: amounts differ, the bank's figure is the one the merge keeps.
#:
#: The bank's copy must still be live: a pair whose synced row was deleted
#: duplicates nothing. Nor does one whose two rows each hold a bank id
#: (`may_be_one_bank_record`).
DUPLICATED_IN_REVIEW = (
    exists()
    .where(
        TransactionMatch.manual_transaction_id == Transaction.id,
        TransactionMatch.status == "pending",
        _BANK_COPY.id == TransactionMatch.synced_transaction_id,
        _BANK_COPY.is_deleted == False,  # noqa: E712
        may_be_one_bank_record(_BANK_COPY, Transaction),
    )
    .correlate(Transaction)
)

#: The cleared rows a pending review is holding beside the bank's own copy —
#: the slice of the cleared balance `domain.bank_balance` reports as
#: `in_review`. Disjoint from CLEARED_AHEAD_OF_BANK by construction (both
#: queueing paths release the person's row's bank link first, and the ladder
#: offers a posted record only rows no bank id has posted against), and kept
#: disjoint here explicitly so a row can never be subtracted from the gap
#: twice.
IN_REVIEW_CLEARED = and_(BALANCE_ROW, CLEARED, DUPLICATED_IN_REVIEW, not_(CLEARED_AHEAD_OF_BANK))


def anchor_ledger(as_of: date):
    """The rows a bank's reported balance should equal on `as_of`.

    What a first sync's opening anchor is measured against, so the anchor is
    exactly the part of the bank's figure the register cannot account for —
    history from before the fetch window. It is the cleared ledger drift
    reads (BALANCE_ROW and CLEARED), less the three slices the bank's figure
    does not contain:

    - CLEARED_AHEAD_OF_BANK — cleared here, not yet posted there. Drift
      already explains these as `unposted_cleared`; counting them in the
      anchor booked them a second time and left drift unexplained by exactly
      their sum the moment the anchor was written.
    - DUPLICATED_IN_REVIEW — the bank's copy of these is already counted.
      This is the defect that wrote an anchor of minus the queued
      duplicates: every low-confidence pair a first sync queued beside a
      YNAB history was summed twice, and the anchor cancelled the second
      copy as if it were pre-window debt. Accepting the merges then left the
      ledger short by the same amount, permanently, behind a row nobody
      could delete.
    - Rows dated after `as_of` — a statement cannot include what has not
      happened yet.

    So once an anchor is written the drift check's `unexplained` is zero by
    construction, except for future-dated cleared rows: the cleared balance
    has no date cutoff (see `not_future` for why), so those surface as drift
    until their date arrives and the bank posts them. That divergence is
    bounded to exactly those rows and is pinned by a test.

    A projection is never in it: it is written `uncleared`, and clearing one
    adopts it as the person's own row (`domain.projected_interest`), so
    CLEARED already excludes it. Said again here so the anchor does not lean
    on that invariant — a projection the bank cannot see must never size the
    gap the anchor fills.
    """
    return and_(
        BALANCE_ROW,
        CLEARED,
        not_(CLEARED_AHEAD_OF_BANK),
        not_(DUPLICATED_IN_REVIEW),
        not_(PROJECTED_INTEREST_ROW),
        not_future(as_of),
    )


# A transfer leg, by either of the two signals that mark one. The partner link
# is the strong signal, but it is not always present: a YNAB import writes legs
# whose partner never appears (the partner account was skipped, or the leg's
# categorized counterpart never entered the pairing pool) so that balances stay
# right. Those rows are still transfers, and recognizing them only by
# `transfer_id` counted them as real income or expense.
# EXISTS, not `payee_id IN (subquery)`. `NULL IN (non-empty set)` is UNKNOWN,
# and `NOT UNKNOWN` is UNKNOWN — so the negation below silently dropped every
# payee-less row from every query using it, but only once the budget had at
# least one transfer payee to make the subquery non-empty. EXISTS is two-valued
# and cannot reproduce that.
TRANSFER_PAYEE = (
    select(Payee.id)
    .where(Payee.id == Transaction.payee_id, Payee.transfer_account_id.isnot(None))
    .correlate(Transaction)
    .exists()
)
TRANSFER_LEG = or_(Transaction.transfer_id.isnot(None), TRANSFER_PAYEE)
NON_TRANSFER = ~TRANSFER_LEG


def _payee_named(names: Collection[str]) -> ColumnElement[bool]:
    """The row's payee is exactly one of `names`. EXISTS for the same NULL
    reason as TRANSFER_PAYEE above: a payee-less row must read as "no",
    never as UNKNOWN. Exact, case and all — these are the names IGAB's own
    writers and a YNAB export spell, not something a person typed."""
    return (
        select(Payee.id)
        .where(Payee.id == Transaction.payee_id, Payee.name.in_(names))
        .correlate(Transaction)
        .exists()
    )


# A row under one of the auto-generated bookkeeping names is a ledger
# correction, not spending anybody did — the set and its story live in
# `domain/payee_names.py` beside the writers' own spellings.
BALANCE_ADJUSTMENT_ROW = _payee_named(BALANCE_ADJUSTMENT_PAYEES)

#: An account's starting balance: the one bookkeeping name of the three that
#: says where the account's counting begins. The activity classifier reads it
#: (`OPENING_BALANCE`), so no report counts an opening as income or spending.
#:
#: Deliberately NOT the whole `BALANCE_ADJUSTMENT_PAYEES` set. A
#: reconciliation adjustment is a correction to a ledger already being
#: counted, and on a cash account it can stand for real spending nobody
#: recorded — so it keeps whatever class its shape gives it.
STARTING_BALANCE_ROW = _payee_named((STARTING_BALANCE_PAYEE,))

_REVIEWED_AGAINST = aliased(Transaction)

#: The row is one side of an open duplicate review whose other side is a
#: transfer leg. Either side: the matcher queues the bank's copy as `synced`,
#: the scan queues whichever row is newer.
#:
#: Such a row may already BE that transfer's leg, seen a second time. The way
#: this was found: a card payment typed as a transfer, then a sync that
#: queued the checking-side bank row against the typed leg and, in the same
#: run, paired that bank row with the card-side bank row. Two transfers for
#: one payment, and the review's accept refused, because both rows it was
#: asked to merge were now legs.
DUPLICATE_OF_A_TRANSFER_LEG = (
    exists()
    .where(
        TransactionMatch.status == "pending",
        or_(
            and_(
                TransactionMatch.synced_transaction_id == Transaction.id,
                _REVIEWED_AGAINST.id == TransactionMatch.manual_transaction_id,
            ),
            and_(
                TransactionMatch.manual_transaction_id == Transaction.id,
                _REVIEWED_AGAINST.id == TransactionMatch.synced_transaction_id,
            ),
        ),
        _REVIEWED_AGAINST.is_deleted == False,  # noqa: E712
        _REVIEWED_AGAINST.transfer_id.isnot(None),
        may_be_one_bank_record(_REVIEWED_AGAINST, Transaction),
    )
    .correlate(Transaction)
)

#: A row that could still be joined to a partner: live, whole (not a split
#: parent and not one of its children), not already linked, and not waiting
#: to be told whether it is a duplicate of a transfer leg
#: (`DUPLICATE_OF_A_TRANSFER_LEG`) — the review answers that, and pairing it
#: first builds a second transfer for the same money.
#:
#: Composed rather than respelled because two callers need exactly this set and
#: they must not drift: the editor's candidate picker
#: (`find_transfer_candidates`) and the sync-time pairing pass
#: (`list_pairable_legs`). Note it deliberately does NOT require a transfer
#: payee — that is the whole point. Two synced legs of one movement arrive with
#: ordinary bank payees on both sides, which is why nothing paired them and why
#: an unpaired savings transfer inflated Ready to Assign by its own amount.
PAIRABLE_LEG = and_(
    NOT_DELETED,
    PARENT_ROW,
    LEAF,
    Transaction.transfer_id.is_(None),
    not_(DUPLICATE_OF_A_TRANSFER_LEG),
)

_partner = aliased(Transaction)

#: The account on the other side of a transfer. The partner link is the strong
#: signal; an orphaned leg falls back to the account its transfer payee names,
#: the same signal TRANSFER_LEG uses to recognise it at all.
#
# `.correlate(Transaction)` is load-bearing. These nest inside another scalar
# subquery whose FROM is `accounts`, and SQLAlchemy only auto-correlates
# against the immediately enclosing SELECT — without it the planner adds
# `transactions` to the inner FROM and the subquery cross-joins.
COUNTERPART_ACCOUNT_ID = func.coalesce(
    select(_partner.account_id)
    .where(_partner.id == Transaction.transfer_id)
    .correlate(Transaction)
    .scalar_subquery(),
    select(Payee.transfer_account_id)
    .where(Payee.id == Transaction.payee_id)
    .correlate(Transaction)
    .scalar_subquery(),
)

#: Does this transfer leg point out of the budget? Coalesced so an
#: unresolvable counterpart reads as "no" rather than NULL — a NULL here would
#: poison every OR it takes part in, which is the bug TRANSFER_PAYEE just fixed.
_COUNTERPART_ON_BUDGET = func.coalesce(
    select(Account.on_budget)
    .where(Account.id == COUNTERPART_ACCOUNT_ID)
    .correlate(Transaction)
    .scalar_subquery(),
    True,
    type_=Boolean,
)
COUNTERPART_OFF_BUDGET = not_(_COUNTERPART_ON_BUDGET)

# Cash-flow rows: plain transactions, categorized transfer legs (YNAB spending
# transfers), and any leg pointing OUT of the budget. That last case is money
# genuinely leaving: a transfer to a brokerage or a mortgage is not internal
# movement just because the user left it uncategorized, and excluding it made
# the saving it represents invisible to every cash-flow report.
#
# Transfers between two on-budget accounts stay out — both legs sit inside the
# budget, so counting either double-counts. That asymmetry is the point: only
# the on-budget leg of an out-of-budget transfer passes, never the tracked side.
CASH_FLOW_ROW = or_(~TRANSFER_LEG, Transaction.category_id.isnot(None), COUNTERPART_OFF_BUDGET)
#: An account the arithmetic may still see. Soft-deleting an account cascades
#: its transactions today, so this looks redundant — but the balance term
#: (`sum_on_budget_balance`) filters deleted accounts while the activity-side
#: predicates below used not to, and Ready to Assign is an identity between
#: the two: any path that ever flags an account without cascading would move
#: the figure with no transaction to explain it. The two sides must be built
#: from one predicate, not two that happen to agree.
LIVE_ACCOUNT = Account.is_deleted == False  # noqa: E712

# Budget cash flow happens on on-budget accounts: plain activity inside
# tracking accounts (dividends, market adjustments, loan interest) moves net
# worth, not budget income/expense. Categorized spending-transfer legs already
# live on the on-budget side (service-enforced), so they pass. Reports that
# take an explicit account filter let the user's selection override this.
# Scoped to the row's own budget: the callers all reach this through a
# budget-scoped category or budget_id filter today, but that is a property of
# the call sites, not of the predicate — a caller filtering by account or
# date alone must not match another budget's accounts.
#
# The scope rides in the row value — `(account_id, budget_id) IN (SELECT id,
# budget_id ...)` — rather than as `Account.budget_id == Transaction.budget_id`
# inside the subquery. Same rows, different plan: a subquery that names the
# outer row is re-run once per transaction (`SubPlan`, loops = every row
# scanned), and on ten years of history that was 28 of the 46 ms of the
# Budget page's activity sum. One that names nothing outside itself is run
# once and hashed. `correlate(None)` says so outright: nothing in the
# enclosing query — one that also joins `accounts`, say — may bind into it.
ON_BUDGET_ACCOUNT = tuple_(Transaction.account_id, Transaction.budget_id).in_(
    select(Account.id, Account.budget_id)
    .where(
        LIVE_ACCOUNT,
        Account.on_budget == True,  # noqa: E712
    )
    .correlate(None)
)

#: The rows the savings-rate family totals by activity class: the Overview's
#: savings-rate card (`ReportService._class_frame`), the Savings Rate and
#: Income vs Expenses tabs (`_monthly_class_totals`) and the savings-rate
#: dialog's contributors (`report_basics.savings_contributors`). The dialog's
#: parts are only worth showing if they are cut from exactly the rows the card
#: divided, so the three read one predicate rather than three lists of the same
#: four clauses. LEAF because a split parent carries no category and so no
#: class of its own.
#:
#: The Budget page's envelope activity sums the same rows
#: (`TransactionRepository.sum_all_categories_by_month`), and reads it by name:
#: the savings figure's held part cuts the page's Available with
#: `sum_categories_dated_after`, and a cut over different rows would hold money
#: the envelope never had.
#:
#: Discretionary spending starts from these rows too
#: (`domain.activity_class.DISCRETIONARY_ROW`, which lives there because it
#: reads the class): its figures are a cut of the SPENDING class these rows
#: total, so the two must be the same rows.
CLASS_TOTAL_ROW = and_(NOT_DELETED, POSTED, LEAF, ON_BUDGET_ACCOUNT)


def account_scope(q: Select, account_ids: Sequence[uuid.UUID] | None) -> tuple[Select, bool]:
    """Apply a report's account scope, and say whether the user chose one.

    The user's selection when there is one, `ON_BUDGET_ACCOUNT` when there is
    not. **None means no selection; an empty list means one was made and
    matched nothing** — `in_([])` renders false, so it returns no rows rather
    than falling through to every on-budget account (the distinction
    `report_scope.scoped` keeps for categories).

    The flag rides along because the class widening turns on the same fact
    (`counted_classes(scoped_accounts=...)`). This block was written out at
    seven report queries and the flag derived at five more places, one of
    them as `bool(account_ids)` seven lines above an `is not None` scope —
    so the scope and the widening could disagree about whether a selection
    existed.
    """
    if account_ids is None:
        return q.where(ON_BUDGET_ACCOUNT), False
    return q.where(Transaction.account_id.in_(account_ids)), True


#: A card, for the credit model: an on-budget liability-classified account.
#: Classification, not `account_type == "credit_card"` — a custom on-budget
#: liability type (a HELOC, a line of credit) behaves identically, and the
#: type string would silently exempt it. Cards are excluded from the budget's
#: cash and never charge Ready to Assign; money reaches them only through
#: their card's envelope (domain/cards.py).
CARD_ACCOUNT = and_(
    LIVE_ACCOUNT,
    Account.on_budget == True,  # noqa: E712
    Account.classification == "liability",
)
#: Scoped by row value and run once, for `ON_BUDGET_ACCOUNT`'s reason: the
#: correlated spelling was 70 of the 77 ms of the card walk's unclaimed-row sum.
ON_CARD_ACCOUNT = tuple_(Transaction.account_id, Transaction.budget_id).in_(
    select(Account.id, Account.budget_id).where(CARD_ACCOUNT).correlate(None)
)
#: A correction of a card's own ledger — its starting balance, or a
#: reconciliation adjustment. Debt the card records, never a purchase for an
#: envelope: not work to categorize (`NEEDS_CATEGORY`), and not a charge
#: wrongly filed as income (`CARD_ROW_FILED_AS_INCOME`).
CARD_LEDGER_CORRECTION = and_(ON_CARD_ACCOUNT, BALANCE_ADJUSTMENT_ROW)


def dated_from_budget_start(budget_start_date) -> ColumnElement[bool]:
    """The row is not older than `budget_start_date`, its account's place in
    the budget — the one spelling of the comparison, whichever way the column
    is reached.

    Two readers reach it two ways: `AFTER_BUDGET_START` below through a
    correlated EXISTS, for queries that select from Transaction alone, and the
    activity classifier through the account row it already joins
    (`activity_class._JOINED_INPUTS`), where an EXISTS per row would undo the
    reason the joins exist. The column differs; the rule about it must not.
    `tests/integration/class_agreement.py` holds the two readings to each
    other over every row of a realistic budget.

    NULL — every account until someone answers — passes, and as TRUE rather
    than UNKNOWN, so the classifier's negation of it is two-valued too.
    """
    return or_(budget_start_date.is_(None), Transaction.date >= budget_start_date)


#: The row is not older than its account's place in the budget.
#:
#: A synced account arrives with whatever history the bank kept, and that
#: history is opening balance, not activity anyone budgeted for. A card
#: brought in with three months of it filled the grid with red for money
#: spent before the budget knew the card existed — and the answer to that
#: red is to pay the card down, not to cover it from Ready to Assign.
#:
#: So such rows are left uncategorized on purpose, and this is what stops
#: the app asking about them forever. Written once, here, because "unfiled
#: work" is decided in exactly one place (`NEEDS_CATEGORY`) and a second
#: spelling of the date comparison is how the badge and the filter would
#: come to disagree about the same row.
#:
#: The reports read the same comparison (`dated_from_budget_start`): a
#: pre-start row nobody filed classes `OPENING_BALANCE` (`activity_class`,
#: rule 4), so a row the register calls opening position is income or
#: spending in no report either.
#:
#: Correlated like `ON_BUDGET_ACCOUNT`, not a bare column comparison: every
#: caller of `NEEDS_CATEGORY` selects from Transaction alone, and a reference
#: to `Account.budget_start_date` would quietly add a cross join and multiply
#: the badge's count by the number of accounts.
AFTER_BUDGET_START = (
    select(Account.id)
    .where(
        Account.id == Transaction.account_id,
        dated_from_budget_start(Account.budget_start_date),
    )
    .correlate(Transaction)
    .exists()
)

#: The row's budget's import anchor month, B−1 (`ImportAnchor.month`), or NULL
#: when no anchor is in force — none written, or the budget re-derives its
#: history (`import_anchor_repo.ANCHOR_IN_FORCE`). Every anchor row of a budget
#: carries the same month (`ex_import_anchor_one_month_per_budget`), so any
#: one answers.
IMPORT_ANCHOR_MONTH = (
    select(ImportAnchor.month)
    .where(ImportAnchor.budget_id == Transaction.budget_id, ANCHOR_IN_FORCE)
    .limit(1)
    .correlate(Transaction)
    .scalar_subquery()
)

_CALENDAR_MONTH = cast(func.date_trunc("month", Transaction.date), Date)

#: A late arrival: a row dated in the anchor month (B−1) that reached IGAB
#: after the import, on an account that came with it.
#:
#: An import early in a month leaves the previous month's stragglers outside
#: the anchor — a charge that clears on the 4th dated the 28th, or one
#: somebody types in late. YNAB's B−1 figures never saw them, and the walks
#: start at B, so they moved cash and nothing else: the money came out of
#: Ready to Assign instead of its envelope, and a card charge read as
#: uncovered debt. Counting them in B puts them where the person budgets
#: without re-deriving any history the anchor exists to retire.
#:
#: Each clause keeps out a row the anchor already describes or never owned:
#: - a YNAB row (`YNAB_ORIGIN`) is in the anchor's figures already; a NULL
#:   origin predates the stamp and is treated the same, the safe direction;
#: - an account linked after the import brings its bank history as opening
#:   position, netted by its Starting Balance (`Account.from_import`);
#: - only the anchor month: an older straggler stays history, as it was.
#:
#: Cheap row-local tests first, so the correlated subqueries run only for the
#: few rows that pass them.
LATE_ARRIVAL = and_(
    func.coalesce(Transaction.created_via, YNAB_ORIGIN) != YNAB_ORIGIN,
    select(Account.id)
    .where(Account.id == Transaction.account_id, Account.from_import == True)  # noqa: E712
    .correlate(Transaction)
    .exists(),
    _CALENDAR_MONTH == IMPORT_ANCHOR_MONTH,
)

#: The month a row counts in for budget math: its own month, or the import
#: month for a `LATE_ARRIVAL`. The one bucket every envelope, card and
#: carryover sum groups by (`TransactionRepository`'s monthly sums, the card
#: timeline, the savings cut, Plan vs Spent), so a late row cannot count in B
#: for one figure and in B−1 for its neighbour. Pure twin:
#: `domain.dates.budget_month`.
#:
#: **Deliberate divergence:** the spending, essentials and discretionary
#: reports keep the row's real date — they answer *when* money was spent,
#: not which month's envelope paid for it. So does every liability sum.
#: `test_late_arrivals.py` pins both sides.
BUDGET_MONTH = case(
    (LATE_ARRIVAL, cast(_CALENDAR_MONTH + literal_column("interval '1 month'"), Date)),
    else_=_CALENDAR_MONTH,
)

#: The row counts before the import month on a budget with an anchor in
#: force — its money is already inside the anchor's figures, so editing it
#: moves no envelope. False on every unanchored budget (the comparison with a
#: NULL anchor is NULL, and NULL is not true). Served beside `BUDGET_MONTH`
#: as `Transaction.predates_import`, so the register can say so instead of
#: letting a recategorized old row look as if it did something.
PREDATES_IMPORT = func.coalesce(
    BUDGET_MONTH < cast(IMPORT_ANCHOR_MONTH + literal_column("interval '1 month'"), Date),
    false(),
)

#: The budget's cash: on-budget and not a card. This is the balance term of
#: Ready to Assign; a card's debt lives beside its set-aside, not in cash.
CASH_ACCOUNT = and_(
    LIVE_ACCOUNT,
    Account.on_budget == True,  # noqa: E712
    Account.classification != "liability",
)

#: The only shape `Account.counts_toward_emergency_fund` may be set on: an
#: off-budget asset that counts as savings. The account endpoints ask this of
#: the row as it will be, so the refusal and the readers below cannot disagree.
#:
#: Each term is load-bearing. On budget, the account's money is already in the
#: envelopes, and counting the account too counts it twice. A liability is
#: owed, not held. And without `counts_as_savings` a transfer into the account
#: classes as spending while the account counts as fund — the household would
#: be told it spent the money it set aside.
_OFF_BUDGET_ASSET = and_(
    Account.on_budget == False,  # noqa: E712
    Account.classification != "liability",
)
EMERGENCY_FUND_ACCOUNT_SHAPE = and_(
    _OFF_BUDGET_ASSET,
    Account.counts_as_savings == True,  # noqa: E712
)

#: An account whose balance is savings: a live off-budget asset that counts as
#: savings — the shape above, which is also the account the classifier's rule 5
#: (`domain/activity_class.py`, TRANSFER_TO_TRACKED_ASSET) sends saved money
#: into. The Savings report lists these under Saved.
#:
#: On-budget accounts are never here, whatever their type: their money is
#: already in the envelopes, and the envelopes say what each dollar is for.
#: Closed accounts stay in — a closed account's past balances were savings —
#: and the report omits one that held nothing in its window.
#: `test_savings_report_sections.py` pins that this and rule 5 agree on every
#: account shape.
SAVINGS_ACCOUNT = and_(LIVE_ACCOUNT, EMERGENCY_FUND_ACCOUNT_SHAPE)

#: A savings account the runway may spend: one of the above whose type holds
#: cash (`domain.account_types.CASH_ACCOUNT_TYPE_KEYS`) — a HYSA, or checking
#: or cash kept off budget. Not a 401k, an IRA or a brokerage (Investment), nor
#: crypto or a house marked as savings (Other Asset): the Savings report lists
#: those, because money put there was saved, but reaching them takes a sale, a
#: tax or a penalty. "How long the money lasts if income stopped" counted
#: every savings account and read years of runway on a budget whose cash
#: covered a small part of that, the rest being retirement and brokerage.
CASH_SAVINGS_ACCOUNT = and_(SAVINGS_ACCOUNT, Account.account_type.in_(CASH_ACCOUNT_TYPE_KEYS))

#: An account the emergency-fund picker may offer: a live, open off-budget
#: asset. `counts_as_savings` is NOT required — the picker turns it on in the
#: same save that marks the account (`services/emergency_fund_choice.py`), so
#: an off-budget reserve nobody marked as savings yet is still choosable.
EMERGENCY_FUND_ACCOUNT_CANDIDATE = and_(
    LIVE_ACCOUNT,
    Account.is_closed == False,  # noqa: E712
    _OFF_BUDGET_ASSET,
)

#: An account whose balance is part of the emergency fund. The flag alone is not
#: enough: a flag left on an account that later moved on budget, stopped
#: counting as savings, closed or was deleted reads false here rather than
#: counting money that is no longer set aside.
EMERGENCY_FUND_ACCOUNT = and_(
    EMERGENCY_FUND_ACCOUNT_CANDIDATE,
    EMERGENCY_FUND_ACCOUNT_SHAPE,
    Account.counts_toward_emergency_fund == True,  # noqa: E712
)


#: A transfer leg whose partner never arrived: the payee names another account,
#: but no row links back. Balances stay right — both sides were written — but
#: nothing marks the row as internal movement, so reports read it as real
#: income or spending until someone disbelieves a chart.
#:
#: A YNAB import produces these in bulk when an account is left out: the far
#: leg is never created, so there is nothing to pair with. One real import
#: made 1,117.
#:
#: Note this is NOT the existing `is_transfer` filter, which tests
#: `transfer_id` alone — `is_transfer=false` returns every ordinary
#: transaction as well as these.
#:
#: `category_id IS NULL` is the third condition and it is load-bearing. A
#: *categorized* transfer leg is a YNAB spending transfer: deliberately
#: unpaired, and correctly counted as spending because the category is the
#: whole point. The importer knows this — it only ever tries to pair
#: uncategorized legs (`importer.py`: `payee.startswith("Transfer : ") and
#: category_id is None`) — so without this condition the predicate counts 169
#: rows on a real export that the importer does not, and the hygiene panel
#: promises a number the list it links to cannot show. Same definition, both
#: sides; asserted against a real import in test_ynab_import.py.
UNPAIRED_TRANSFER_LEG = and_(
    TRANSFER_PAYEE,
    Transaction.transfer_id.is_(None),
    Transaction.category_id.is_(None),
)


#: A row the user still has to file: no category, and it is the kind of row a
#: category is *for*.
#:
#: The three exclusions all matter, and each was wrong somewhere before this
#: existed:
#:
#: - `LEAF` — a split parent carries no category by design; its legs do.
#: - `ON_BUDGET_ACCOUNT` — off-budget rows (market movement, payroll
#:   contributions, loan interest) are net-worth movement, not spending
#:   awaiting a category.
#: - `CASH_FLOW_ROW` — the load-bearing one. Testing `transfer_id IS NULL`
#:   instead recognises only a *linked* transfer, so a leg whose partner never
#:   turned up (a skipped account, an unmatched pair) was counted as needing a
#:   category. A real YNAB import produced 1,117 of those. `CASH_FLOW_ROW`
#:   reads TRANSFER_LEG, which knows a transfer by its payee as well as its
#:   link — and it keeps the case that genuinely does need one: a transfer to
#:   an OFF-budget account is a mortgage payment, and budgeting for it is the
#:   whole point.
#:
#: Stated as an invariant: **needs a category** agrees with **counts as budget
#: cash flow**. A row that does not count cannot need one; a row that counts
#: and has none, does. `CASH_FLOW_ROW`'s middle arm (`category_id IS NOT NULL`)
#: is dead here because of the first condition, so the two compose exactly.
#: POSTED is deliberately NOT part of this. Whether a category applies to a row
#: is a fact about the row; whether it is *work the user can do now* is a
#: question the caller asks. Counters (the badge, the per-account count) add
#: POSTED because a pending amount is provisional and often arrives with its
#: payee. The Uncategorized filter does not, because a filter shows rows that
#: match rather than tallying a workload. That divergence is intended, is
#: bounded to exactly the pending uncategorized rows, and is pinned by a test —
#: do not "fix" it into agreement.
#:
#: The second narrowing is `AFTER_BUDGET_START`: a row that predates its own
#: account's arrival in the budget is opening position, not unfiled work. See
#: `Account.budget_start_date` — NULL there means the account never answered
#: the question, and nothing changes.
#:
#: The third is `CARD_LEDGER_CORRECTION`, and it is the one place this rule
#: parts from "counts as budget cash flow" — on purpose, and bounded to rows
#: under a `BALANCE_ADJUSTMENT_PAYEES` name on a card. A card's starting
#: balance is debt it arrived with; no envelope ever paid for it, so it sits in
#: the card's Not covered and is retired by assigning to the card
#: (domain/cards.py). Asking for a category read "1 to categorize" on every
#: card created with a balance, forever — seven of seventeen sample cards —
#: and filing one in an envelope would book the old debt as this month's
#: spending. Pinned in test_needs_category_card_corrections.py.
NEEDS_CATEGORY = and_(
    Transaction.category_id.is_(None),
    LEAF,
    ON_BUDGET_ACCOUNT,
    CASH_FLOW_ROW,
    AFTER_BUDGET_START,
    not_(CARD_LEDGER_CORRECTION),
)


#: Not yet approved by the person. Bank-fed and AI-made rows arrive this way.
#: Spelled once: it was `approved == False` written out in six places.
UNAPPROVED = Transaction.approved == False  # noqa: E712

#: The two kinds of work a person can act on — per TRANSACTION, never per
#: split line.
#:
#: Every count of "needs your attention" reads these — the account page's
#: review banner, the budget-wide badge, the sidebar's per-account dot — and
#: each row carries them as `awaiting_approval` / `awaiting_category`, so the
#: register's "load until every review row is in" loop counts the same rows
#: the banner does. They had drifted three ways: the banner scoped itself to
#: `parent_transaction_id IS NULL` by hand and so never saw an unfiled split
#: line; the sidebar counted the line itself; and the register, which pages
#: whole transactions, could never load a line, so a total that counted lines
#: paged it through the entire history looking for one.
#:
#: A transaction, then: a split whose line is unfiled is ONE transaction to
#: file, counted at its parent (`HAS_UNFILED_LINE`). Approval is a split's as a
#: whole.
#:
#: POSTED in both, on purpose: a pending row's amount is provisional and its
#: payee often arrives with it, so it is not yet work — not to file, and not
#: to approve. A pending row is on its way, counted apart (PENDING_ROW); it is
#: asked for approval once it posts, and "Enter now" takes it out of pending
#: and approves it at once. The Uncategorized *filter* keeps pending rows — a
#: filter shows what matches; a count says what is waiting — so the two can
#: differ by the pending uncategorized rows, and only by those. Pinned in
#: test_offbudget_categories.py.
_UNFILED_LINE_PARENTS = (
    select(Transaction.parent_transaction_id)
    .where(Transaction.parent_transaction_id.is_not(None), NOT_DELETED, POSTED, NEEDS_CATEGORY)
    # A set of parents, not a lookup per row: the outer query's Transaction is
    # a different row from the line this reads.
    .correlate(None)
)
HAS_UNFILED_LINE = Transaction.id.in_(_UNFILED_LINE_PARENTS)
NEEDS_APPROVAL = and_(PARENT_ROW, POSTED, UNAPPROVED)
NEEDS_FILING = and_(PARENT_ROW, POSTED, or_(NEEDS_CATEGORY, HAS_UNFILED_LINE))
AWAITING_APPROVAL = and_(NOT_DELETED, NEEDS_APPROVAL)
AWAITING_CATEGORY = and_(NOT_DELETED, NEEDS_FILING)


#: An AI-created transaction still waiting for the user to look at it.
#:
#: Two surfaces read this and they must not be able to disagree: the count
#: behind the AI Activity nav badge, and the field that decides which rows the
#: page files under "Needs your approval". They were one inline `where` and one
#: thing the client could not compute, which is the arrangement that produced
#: "the badge said 3 while the register drew 930" for the category rule.
#:
#: `created_via LIKE 'ai%'` covers both `ai_receipt` and `ai_nl`. The
#: exclusions are AWAITING_APPROVAL's: a soft-deleted row, a split child and a
#: pending row are not things the user can act on.
AI_NEEDS_REVIEW = and_(AWAITING_APPROVAL, Transaction.created_via.like("ai%"))


#: A row a scanned receipt could be the paper for: posted, a whole
#: transaction, not itself an AI draft, and carrying no receipt already.
#: A receipt waiting for an account is offered the one row in the budget
#: that matches it (`receipt_placement.bank_match`); a row with a receipt is
#: somebody else's, and an AI row is another scan — offering either would
#: pair two receipts, or a receipt with itself.
#: The row carries a receipt image.
HAS_RECEIPT = exists(
    select(1)
    .select_from(TransactionAttachment)
    .where(
        TransactionAttachment.transaction_id == Transaction.id,
        TransactionAttachment.is_deleted == False,  # noqa: E712
    )
)

RECEIPT_CANDIDATE_ROW = and_(
    BALANCE_ROW,
    or_(Transaction.created_via.is_(None), not_(Transaction.created_via.like("ai%"))),
    not_(HAS_RECEIPT),
)

#: The complement, for the opposite question: a row a receipt has already
#: been entered as — another scan's row, or one carrying a receipt. Never a
#: row to pair a new scan with (above), which is exactly why a rescan of an
#: entered receipt sailed past the matcher and landed beside it, unannounced.
RECEIPT_ENTERED_ROW = and_(BALANCE_ROW, or_(Transaction.created_via.like("ai%"), HAS_RECEIPT))


#: The rows a liability's own ledger is made of, by kind. The line is the one
#: `domain/activity_class.py` already draws for reports: a transfer leg on a
#: tracked debt is principal moving (`TRANSFER_INTERNAL` / `DEBT_PRINCIPAL`),
#: a plain row on it is "Interest & fees" (`DEBT_INTEREST`). So a payment is
#: money that ARRIVED FROM ANOTHER ACCOUNT, and only that — not the month's
#: net movement, which subtracted YNAB's interest rows from the payment and
#: then accrued the same interest again from the rate, so a $3,000 mortgage
#: payment read as $1,382 and "never pays off". A plain deposit typed onto
#: the loan (no partner account) is deliberately NOT a payment: the register
#: and the reports call it interest & fees too, and counting it here would
#: make YNAB's balance adjustments into payments. `PLAIN_DEPOSIT_ROW` exists
#: so the liability page can say that such rows are being left out.
#:
#: The starting balance is neither kind, as the classifier says
#: (`OPENING_BALANCE`): the row that opens a loan with its whole principal is
#: where the ledger begins, not a charge. Only a month with a payment in it
#: reads interest (`liability_service._charged_interest`), and that guard
#: still covers an opening row under any other name — but a first sync
#: anchors a tracked loan the day before its oldest row, often in a month a
#: payment arrived, and the whole principal then read as that month's
#: interest and suppressed the estimate.
#:
#: A projected interest row (PROJECTED_INTEREST_ROW) IS in DEBT_INTEREST_ROW,
#: deliberately: it is the month's charge as far as the ledger knows, so the
#: liability page's estimate steps aside for it (`_charged_interest`) rather
#: than adding the same interest on top. LENDER_INTEREST_ROW is the lender's
#: own rows only — what the projection planner asks "has the real one
#: arrived?" of, and so what retires a projection.
_PLAIN_LEDGER_ROW = and_(BALANCE_ROW, NON_TRANSFER, not_(STARTING_BALANCE_ROW))
LOAN_PAYMENT_ROW = and_(BALANCE_ROW, Transaction.amount > 0, TRANSFER_LEG)
DEBT_INTEREST_ROW = and_(_PLAIN_LEDGER_ROW, Transaction.amount < 0)
LENDER_INTEREST_ROW = and_(DEBT_INTEREST_ROW, not_(PROJECTED_INTEREST_ROW))
PLAIN_DEPOSIT_ROW = and_(_PLAIN_LEDGER_ROW, Transaction.amount > 0)


def opening_position(month: date) -> ColumnElement[bool]:
    """The rows an account's balance stood on as `month` opened — last
    month's close, which is what a lender charges the month's interest on.

    Everything dated before the month, and the account's Starting Balance if
    it falls inside the month: a first sync anchors a tracked loan the day
    before its oldest row, often mid-month, and that row is where the ledger
    begins — the position the month opened with, not something that happened
    during it. A Starting Balance dated in a LATER month is not part of this
    one's opening, so it is bounded to the month.

    Bounded by the month rather than by today, which is what makes it
    as-of: a payment dated later this month, or a scheduled one dated next
    month, cannot move a figure about the month's opening. `month` may be
    any day of the month it names.
    """
    opens = month_start(month)
    return and_(
        BALANCE_ROW,
        or_(
            Transaction.date < opens,
            and_(STARTING_BALANCE_ROW, Transaction.date < add_months(opens, 1)),
        ),
    )


#: The counterpart of a transfer leg is one of the budget's cash accounts.
#: Two-valued: EXISTS, never NULL, so it is safe under negation.
COUNTERPART_IS_CASH = (
    select(Account.id)
    .where(Account.id == COUNTERPART_ACCOUNT_ID, CASH_ACCOUNT)
    .correlate(Transaction)
    .exists()
)

#: Money reaching a card from the budget's own cash: the outflow side of the
#: card's envelope (`sum_card_payments_by_month`).
#:
#: Shape-free on purpose — the caller adds its own row shape — because
#: `UNCLAIMED_CARD_ROW` below is defined as the negation of this. Written
#: out twice, the two stop being complements: the first spelling required
#: `NON_TRANSFER` on the credit side while this side required a *cash*
#: counterpart, so a card paid off from an off-budget account, or a card→card
#: balance transfer, satisfied neither and fell into no term at all. The
#: reserve identity then read the whole set-aside as drift, on a history that
#: is perfectly ordinary.
CARD_PAYMENT_FROM_CASH = and_(Transaction.amount > 0, TRANSFER_LEG, COUNTERPART_IS_CASH)


#: A split parent's legs, for a rule that has to see through the parent.
_leg = aliased(Transaction)

#: A split leg's parent, for a rule that reads what the legs itemise. Any
#: query using `PAYEE_OF_RECORD` needs `join_split_parent`.
SPLIT_PARENT = aliased(Transaction)


def join_split_parent(stmt: Select) -> Select:
    """Bring in `SPLIT_PARENT` for a query that reads `PAYEE_OF_RECORD`.

    An outer join: a row that is not a split leg has no parent, and must stay.
    """
    return stmt.outerjoin(SPLIT_PARENT, Transaction.parent_transaction_id == SPLIT_PARENT.id)


def _payee_of_record(parent_payee: ColumnElement | InstrumentedAttribute) -> ColumnElement:
    """The one statement of the rule; the two spellings below differ only in
    how they reach the parent row."""
    return func.coalesce(Transaction.payee_id, parent_payee)


#: The purchase a leaf row belongs to: a split leg's parent, else the row
#: itself. Splits are one trip to the shop, so a count of purchases counts
#: these, never legs — Payee Analysis, Day Patterns and the Dispensable report.
PURCHASE_ID = func.coalesce(Transaction.parent_transaction_id, Transaction.id)

#: Payee of record for a leaf row: its own, falling back to its split parent's.
#: Splits are one trip to the shop with the legs itemised, so the parent names
#: where the money went — but the legs are what carry categories, and therefore
#: classes. Reading the parent row instead would classify the whole basket by
#: its net sign, counting a savings-tagged leg as spending.
PAYEE_OF_RECORD = _payee_of_record(SPLIT_PARENT.payee_id)

_parent = aliased(Transaction)

#: `PAYEE_OF_RECORD` without the join, for `with_expression`, which loads onto
#: rows selected by statements that never joined `SPLIT_PARENT`. Served as
#: `payee_of_record_id`: a split leg carries no payee of its own, so a list of
#: legs (the budget's Activity peek, a report drill) drew "—" for a basket the
#: register names plainly.
PAYEE_OF_RECORD_ID = _payee_of_record(
    select(_parent.payee_id)
    .where(_parent.id == Transaction.parent_transaction_id)
    .correlate(Transaction)
    .scalar_subquery()
)


def in_category_scope(category_ids) -> ColumnElement[bool]:
    """A row is in a category scope if its OWN category is — or, for a split
    parent, if any of its legs' categories are.

    The plain `category_id.in_(...)` breaks on any report that is
    parent-centric. A split parent carries no category, so scoping the Timeline
    to a category — or a tag, or a saved filter — dropped every split
    transaction the household had, silently and completely. The report went
    quieter the more precisely you asked.

    Only for `PARENT_ROW` queries. A LEAF query already has the category on the
    row and wants `scoped()`; using this there would make a split CHILD match
    on a sibling's category.

    Live legs only. Editing a split's lines and undoing a split both
    soft-delete legs and leave their `parent_transaction_id` set, so without
    the term a parent stayed in the scope of a category none of its live legs
    carried: re-split a Costco trip from Groceries to Household and a
    Groceries-scoped Timeline still listed it.
    """
    return or_(
        Transaction.category_id.in_(category_ids),
        select(_leg.id)
        .where(
            _leg.parent_transaction_id == Transaction.id,
            _leg.is_deleted == False,  # noqa: E712
            _leg.category_id.in_(category_ids),
        )
        .correlate(Transaction)
        .exists(),
    )


def row_category(predicate):
    """A row whose own category satisfies a `category_filters` predicate.

    EXISTS rather than `category_id IN (subquery)`: two-valued, so it is safe
    under negation, and a row with no category simply fails it — exactly the
    trap `TRANSFER_PAYEE` and `IN_SYSTEM_GROUP` each document. This is the one
    lift from a category rule to a row rule; spelling a second one inline is
    how "the row's category is in a system group" came to exist twice.
    """
    return (
        select(Category.id)
        .where(Category.id == Transaction.category_id, predicate)
        .correlate(Transaction)
        .exists()
    )


#: A row filed to a sinking fund (`category_filters.IS_SINKING_FUND`): the rows
#: the essentials figures spread over twelve months when the budget's
#: "spread yearly bills" setting is on.
IN_SINKING_FUND = row_category(IS_SINKING_FUND)


#: A live, posted category-carrying row on a card: the one shape both
#: claims on card rows are cut from. `CARD_RESERVING_ROW` and
#: `UNCLAIMED_CARD_ROW` below are this plus opposite answers to "did a
#: spendable category claim it", so they cannot come to disagree about which
#: rows are card rows at all.
_CARD_LEAF = and_(NOT_DELETED, LEAF, POSTED, ON_CARD_ACCOUNT)

#: A card row a spending envelope claims: the rows a card's Set aside is
#: reserved from (`domain/cards.py`, the walk's step 4) and released by
#: (step 1). `sum_credit_outflows_by_category` sums exactly these by
#: (category, card, `BUDGET_MONTH`), and the transaction listing serves them
#: as `card_reserving=true` — so "what set this money aside" opens the rows
#: the walk read, not a second spelling of them that could list a refund the
#: reserve never saw.
#:
#: `row_category(SPENDABLE)`, not `category_id IN (spendable ids)`: the same
#: lift `UNCLAIMED_CARD_ROW` negates, so the two stay complements by
#: construction.
CARD_RESERVING_ROW = and_(_CARD_LEAF, row_category(SPENDABLE))


#: A card row the budget has no claim on: **the complement**, written as
#: one, of the two sums that DO claim card rows —
#:
#: - not a payment from the budget's cash — `CARD_PAYMENT_FROM_CASH` above,
#:   the same expression `sum_card_payments_by_month` selects on;
#: - not a category's own money coming back — `category_filters.SPENDABLE`,
#:   through `CARD_RESERVING_ROW` above, the predicate
#:   `sum_credit_outflows_by_category` selects on.
#:
#: Both sides read the same two constants, so they cannot stop being
#: complements. They stopped twice when they were spelled out separately, and
#: the second time it was this line: `category_id IS NULL` is not the negation
#: of "the row's category is spendable", and the gap between them is precisely
#: a row filed to a category that exists but cannot release — a system-group
#: (income) category, a card's own envelope, a soft-deleted one. A rewards
#: credit filed to Ready to Assign therefore reduced a card's balance and
#: reached no term at all: reported as drift, permanently, growing with every
#: such row. `NOT EXISTS` subsumes the NULL case rather than naming it.
#:
#: What is left is a partner paying the card themselves, a promotional credit,
#: a bank adjustment, a balance transfer from another card, a rebate the user
#: called income — and, in the other direction, a charge that has arrived from
#: bank sync and not been filed yet, or a cash advance. It moves what is owed
#: and touches no envelope, which is correct — and is exactly why the reserve
#: identity has to name it rather than read it as drift
#: (`domain/cards.py reserve_discrepancy`, bounds T1 and T3).
#:
#: **Both signs, and the sum is a signed net.** This carried `amount > 0`
#: until 2026-08-30, so it claimed only the credits. An unfiled *charge*
#: reached no term at all — and any budget with live bank sync grows those
#: continuously, by construction. Worse, the half-claim made the check lie:
#: T1's left side moves by the NET of these rows and its allowance by the
#: POSITIVE half, so on a real card the bound cleared by a margin equal, to
#: the cent, to the rows it could not see. It passed by exactly the amount it
#: was failing to count, and only because the sign happened to fall that way
#: ("Two Ledgers, One Debt"). A complement is a complement in both
#: directions or it is a third spelling waiting to drift.
#:
#: **Shape: LEAF, matching `sum_credit_outflows_by_category`**, because the
#: question this asks — did a category claim this money? — is answered on the
#: leg, not on the parent. Under `PARENT_ROW` a split parent is uncategorized
#: *by construction*, so a split refund on a card was counted here AND as its
#: legs' release: the same money in two terms, widening T1 and T3 by its own
#: amount and hiding real drift of that size. Mixing the two shapes is the
#: trap this module's docstring opens with.
UNCLAIMED_CARD_ROW = and_(
    _CARD_LEAF,
    not_(row_category(SPENDABLE)),
    not_(CARD_PAYMENT_FROM_CASH),
)

#: A charge on a card filed to an income category: money going out, claimed as
#: money coming in. Not an integrity failure — the arithmetic matches an
#: uncategorized row — but a visibility one: the envelope term skips system
#: groups, so the spending lands in Uncovered with no envelope ever naming it.
#:
#: Two exclusions, one rationale. Cash accounts are out of scope entirely: an
#: income-filed outflow there is YNAB's own convention for a reconciliation
#: adjustment. And on cards, rows under a `BALANCE_ADJUSTMENT_PAYEES` name are
#: skipped by payee — YNAB writes the *identical* adjustment when reconciling
#: a card, and encoding the skip as "cash accounts only" read twelve imported
#: reconciliation rows and a starting balance as thirteen card charges filed
#: as income. Ledger corrections are not spending to give an envelope.
#:
#: Two readers, one spelling: the hygiene check counts these
#: (`account_hygiene._card_rows_filed_as_income`) and the repair script
#: unfiles them (`scripts/repair_card_payment_transfers.py`). They disagreed
#: about adjustment rows for exactly as long as each spelled this itself.
CARD_ROW_FILED_AS_INCOME = and_(
    NOT_DELETED,
    Transaction.amount < 0,
    row_category(IN_SYSTEM_GROUP),
    ON_CARD_ACCOUNT,
    not_(CARD_LEDGER_CORRECTION),
)


# ─── Tags on the row's category ──────────────────────────────────────────────
#
# Guarded by the NOT NULL test: `NULL IN (...)` is UNKNOWN, not FALSE,
# and a CASE arm evaluating to UNKNOWN differs from one evaluating FALSE only
# by luck of ordering. Keep every arm two-valued. `category_tagged` is what
# the activity classifier reads for the savings and debt tags; it lived there
# as `_tagged` until the essentials report needed the same shape.


def category_tagged(*system_keys: str):
    """Rows whose category carries any of these system tags.

    The necessity tiers build their tag arms from this with the keys in
    `domain.activity_class.TIER_TAG_KEYS` — categories only; see there for
    why the payee arm was retired.
    """
    return and_(
        Transaction.category_id.isnot(None),
        Transaction.category_id.in_(tagged_category_ids(*system_keys)),
    )


#: A row a spending report counts, whichever way its money went: the ONE row
#: set behind "spending" on every report of that shape — Spending Trends,
#: Where it went, Seasonality, Payees and Day Patterns, all
#: through `ReportService._spending_query`, plus the AI spending tool and the
#: Overview's Top Spending card. Apply the class set (`counted_classes`, with
#: `apply_class_joins`) and the account scope (`account_scope`) beside it:
#: they widen together, so they are applied together.
#:
#: **Net of refunds.** No sign term: a spending-class inflow — a refund filed
#: to Groceries — lowers Groceries' spending, exactly as it lowers the
#: envelope's activity and the Expenses bar on Income vs Expenses, which sums
#: the same class over `CLASS_TOTAL_ROW`. This carried `amount < 0`, and the
#: same twelve months read three ways: gross on Trends and the Breakdown,
#: gross-plus-uncategorized on Payees and Day Patterns, net on Income vs
#: Expenses and Burn Rate — a month of $6,300 net read $10,400 on Trends.
#: The class does the work a sign cannot: an uncategorized inflow classes
#: INCOME and a row in the system group classes INCOME, so neither can reach
#: a spending total by being positive.
#:
#: **Uncategorized is counted**, and shown as its own line wherever a report
#: lists categories: `_spending_query` outer-joins Category. The category
#: rollups used to inner-join it, so they came in under Payees and Day
#: Patterns by exactly the uncategorized spending, the one gap this carried.
#:
#: `not_(row_category(IN_SYSTEM_GROUP))`, not `row_category(SPENT_ENVELOPE)`:
#: the positive EXISTS fails an uncategorized row.
#:
#: Each report once spelled this by hand, and the copies drifted:
#: `SPENT_ENVELOPE` reached two of them and not Day Patterns or Payee
#: Analysis, so over an explicit tracked-brokerage selection a -400 filed to
#: Ready to Assign read 20 on the Breakdown and 420 on the two beside it.
SPENDING_ROW = and_(
    NOT_DELETED,
    POSTED,
    LEAF,
    CASH_FLOW_ROW,
    not_(row_category(IN_SYSTEM_GROUP)),
)


#: A row a plan report reads: the SHAPE half of what the plan-vs-actual family
#: counts against what `BUDGETED_ENVELOPE` counts as "assigned". **No report
#: reads this directly** — they read `domain.activity_class.PLAN_LEDGER`, which
#: selects the class beside it, and `domain.plan.plan_effect`, which says what
#: each row does to the plan: spent, moved in, or nothing. Shape and policy
#: travel together because spelling either half at a call site is what let the
#: readers disagree.
#:
#: Either sign. It was `SPENDING_ROW` narrowed (`amount < 0`), so it saw only
#: money leaving an envelope, and everything filed INTO one vanished: a refund
#: never reduced "spent", and a transfer from savings into a Medical envelope
#: that paid a 2,000 bill read as a 2,000 overrun on a plan the household had
#: funded — the budget page, which nets the envelope's activity, showed the
#: same envelope on plan. Half of a Cumulative Variance line was that.
#:
#: The terms each earned their place when this existed twice, byte-identical,
#: in `cumulative_variance` and `budget_vs_actual`:
#:
#: - `ON_BUDGET_ACCOUNT`: categorized rows on tracking accounts counted as
#:   spent; nothing is ever assigned against a tracking account.
#: - `PLANNED_ENVELOPE`: rows filed into system-group categories counted as
#:   spent while `BUDGETED_ENVELOPE` excludes them from assigned, and a card's
#:   envelope, which plans paydown and never spending. Deleted categories stay
#:   IN, exactly as `SPENT_ENVELOPE` documents — the money moved, and deleting
#:   the envelope afterwards does not unspend it.
#: - The activity class, which cannot live in this module at all — it reads
#:   `ACTIVITY_CLASS`, which is built from these constants.
#:
#: Filed somewhere: the foreign key is `ON DELETE SET NULL`, so a category id
#: names a Category row, deleted or not.
PLAN_LEDGER_ROW = and_(
    NOT_DELETED,
    POSTED,
    LEAF,
    CASH_FLOW_ROW,
    ON_BUDGET_ACCOUNT,
    Transaction.category_id.isnot(None),
    row_category(PLANNED_ENVELOPE),
)


# ─── Free-text search ────────────────────────────────────────────────────────
#
# One predicate for "does this row match what the user typed in the search
# box". It lives here, beside every other SQL rule over transactions, because
# both register queries (one account, and budget-wide) ask it and a second
# spelling of "matches the search" is how two registers come to disagree
# about what a search means.

#: A term that reads as a number: "12.34", "$1,200", "12." or ".34". Both dot
#: forms are half-typed states — "12." is one keystroke inside "12.34" — and
#: rejecting them blanked the register mid-word, which reads as "typing a dot
#: breaks search". A term with anything else in it ("12 west") is a payee
#: fragment, not an amount.
_AMOUNT_SEARCH_RE = re.compile(r"\d+\.?\d*|\.\d+")

#: The amount as the register draws it, unsigned and to two places: -1200.0000
#: becomes "1200.00". The column is Numeric(19, 4), so matching its raw text
#: would compare against "1200.0000" and make a search for "00" find nearly
#: everything.
AMOUNT_AS_TEXT = cast(func.round(func.abs(Transaction.amount), 2), String)


def amount_search_text(search: str) -> str | None:
    """The digits of a numeric search term, as they appear in `AMOUNT_AS_TEXT`.

    `None` when the term is not a number at all. Currency dressing is stripped
    so "$1,200" and "1200" are the same search.
    """
    raw = search.strip().lstrip("$").replace(",", "")
    if not _AMOUNT_SEARCH_RE.fullmatch(raw):
        return None
    return raw


def search_matches(search: str):
    """Free text matches payee name or memo — and the amount when it's numeric.

    **Every term is a partial match, amounts included.** An amount used to be
    the one exception: it compared `abs(amount) = 12.34`, so a register that
    matched "star" against "Starbucks" answered "12" with only the rows that
    cost exactly twelve dollars, and answered "12." — the same search one
    keystroke later — with the same twelve-dollar rows rather than the $12.34
    the user was typing towards. Substring-matching the drawn amount makes a
    number behave like every other term in the box: "12" finds $12.34, $112.00
    and $1,200.00, and each further keystroke narrows it.

    Callers needing an exact amount have the `amount:` token, which is a
    range filter (`amount_min`/`amount_max`) and stays exact on purpose.

    Requires the `Payee` join.
    """
    pattern = f"%{search}%"
    clauses: list[ColumnElement[bool]] = [
        Payee.name.ilike(pattern),
        Transaction.memo.ilike(pattern),
    ]
    digits = amount_search_text(search)
    if digits is not None:
        clauses.append(AMOUNT_AS_TEXT.like(f"%{digits}%"))
    return or_(*clauses)


# ─── Cash projection: what the fixed layer re-applies ────────────────────────
#
# The cash projection has two layers that must partition the register: fixed
# events (schedules, inferred subscriptions) and a bootstrap over the history
# left over. A row the fixed layer re-applies has to leave the history, and
# nothing else may: a row in neither layer is spending the projection forgets,
# and a row in both is spending it counts twice.

#: What an inferred subscription is made of: a charge in a Subscription-tagged
#: category. The arm that projects subscriptions reads these rows, and the
#: history leaves out exactly these rows for the payees it projects.
SUBSCRIPTION_CHARGE = and_(category_tagged("subscription"), Transaction.amount < 0)


class ScheduleShape(Protocol):
    """What `reapplied_by_schedule` reads off a schedule."""

    @property
    def id(self) -> uuid.UUID: ...
    @property
    def payee_id(self) -> uuid.UUID | None: ...
    @property
    def category_id(self) -> uuid.UUID | None: ...
    @property
    def account_id(self) -> uuid.UUID: ...
    @property
    def amount(self) -> Decimal: ...
    @property
    def frequency(self) -> str: ...


def reapplied_by_schedule(schedule: ScheduleShape) -> ColumnElement[bool]:
    """The register rows a projected schedule stands in for.

    Always the rows the scheduler created for it. For a recurring schedule,
    also the hand-entered or bank-synced rows of the same bill: the same payee
    of record (and category, when the schedule has one) — or, for a schedule
    with no payee, which is every schedule IGAB's own editor makes, the same
    category on the same account. Only rows moving money the same way as the
    schedule: a refund into the rent envelope is not rent.

    Keyed on the payee alone, the exclusion missed every editor-made schedule
    and swept up a payee's unrelated spending. A `once` schedule stands in for
    one event rather than a flow, so its payee's history stays sampled.

    NULL for some rows (no payee, no category), so negate it only through
    `none_of`. Requires the `SPLIT_PARENT` outer join.
    """
    created = Transaction.scheduled_transaction_id == schedule.id
    if schedule.frequency == ScheduleFrequency.ONCE.value or schedule.amount == 0:
        return created
    same_way = Transaction.amount < 0 if schedule.amount < 0 else Transaction.amount > 0
    if schedule.payee_id is not None:
        bill = [PAYEE_OF_RECORD == schedule.payee_id]
        if schedule.category_id is not None:
            bill.append(Transaction.category_id == schedule.category_id)
    elif schedule.category_id is not None:
        bill = [
            Transaction.category_id == schedule.category_id,
            Transaction.account_id == schedule.account_id,
        ]
    else:
        return created
    return or_(created, and_(same_way, *bill))


def reapplied_by_subscriptions(payee_ids: Collection[uuid.UUID]) -> ColumnElement[bool]:
    """The charges the subscription arm projects, for the payees it projects.

    The exclusion used to take every row of those payees in every category, so
    a shop with a $15 subscription and $100 a week of household spending lost
    the household spending from both layers. Matches nothing for no payees.
    """
    if not payee_ids:
        return false()
    return and_(Transaction.payee_id.in_(payee_ids), SUBSCRIPTION_CHARGE)


def none_of(*predicates: ColumnElement[bool]) -> ColumnElement[bool]:
    """Rows matching none of `predicates`, a NULL counting as no match.

    `~or_(...)` is not that: SQL's NOT of an unknown is unknown, and WHERE drops
    unknowns. `payee_id NOT IN (...)` is unknown for every row with no payee —
    every split line typed in the UI — which is how the cash projection's
    history lost all of them as soon as one schedule carried a payee.
    """
    if not predicates:
        return true()
    return or_(*predicates).is_not(true())


# ─── Register order ───────────────────────────────────────────────────────────

#: The register's default order, top-down: what still needs doing, then what is
#: waiting on the bank, then what is finished. Reconciled rows land last — a
#: settled row is a row nobody has to look at again, and interleaving hundreds
#: of them by date buries the handful that still want attention.
#:
#: Each rung carries the same rule twice on purpose: once as SQL (the server
#: PAGES in this order, so which rows arrive at all depends on it) and once in
#: Python (so the ladder can be tested without a database, and so the client's
#: copy has something to be checked against). The two spellings sit on one line
#: each so a divergence is visible rather than inferred, the rank is the index
#: rather than a number written down twice, and `shared/register_order_cases
#: .json` runs the same table against this ladder and the client's.
#:
#: Order of the rungs is load-bearing where a row matches two:
#:
#: - Pending first, whatever else is true of it: it has its own section and is
#:   provisional money.
#: - `NEEDS_CATEGORY` above every cleared state, so a reconciled row that is
#:   still unfiled does NOT sink — it is not finished work.
#: - Unapproved above uncleared: an import can land `reconciled` and
#:   `approved = false` on one row, and the half that matters is the unread one.
RegisterMatch = Callable[[Mapping[str, object]], bool]

REGISTER_LADDER: tuple[tuple[str, ColumnElement[bool], RegisterMatch], ...] = (
    ("pending", Transaction.cleared == "pending", lambda r: r["cleared"] == "pending"),
    ("needs_category", NEEDS_CATEGORY, lambda r: bool(r["needs_category"])),
    ("unapproved", UNAPPROVED, lambda r: not r["approved"]),
    ("uncleared", Transaction.cleared == "uncleared", lambda r: r["cleared"] == "uncleared"),
    ("cleared", Transaction.cleared == "cleared", lambda r: r["cleared"] == "cleared"),
    ("reconciled", Transaction.cleared == "reconciled", lambda r: r["cleared"] == "reconciled"),
)

#: The ladder as an ORDER BY term. `else_` is one past the last rung so a row
#: matching nothing sorts below everything rather than silently beside the
#: reconciled ones.
REGISTER_RANK = case(
    *[(condition, rank) for rank, (_, condition, _) in enumerate(REGISTER_LADDER)],
    else_=len(REGISTER_LADDER),
)


def register_rank(row: Mapping[str, object]) -> int:
    """The ladder's rank for a row given as `{cleared, approved, needs_category}`.

    The pure half of `REGISTER_RANK`, and the half the shared cases run.
    """
    for rank, (_, _, matches) in enumerate(REGISTER_LADDER):
        if matches(row):
            return rank
    return len(REGISTER_LADDER)


#: The rungs that still want a person: pending, unfiled, unapproved. They are
#: the register's Pending and Needs Review sections, and the ledger order below
#: keeps them on the first pages for the same reason the ladder does — the
#: register keeps fetching until it holds every row the review badge counts,
#: and in plain date order one old unapproved row would page in the whole
#: history to find it.
ATTENTION_RUNGS = [name for name, _, _ in REGISTER_LADDER].index("uncleared")

#: The order a register with a running balance pages in: the attention rungs
#: first, as in the ladder, then every other row in pure date order. Below the
#: attention rungs the ladder's state ranks would interleave a running total
#: out of order — uncleared above cleared above reconciled — so they collapse
#: into one rank and the date tiebreak decides.
LEDGER_RANK = case(
    (REGISTER_RANK < ATTENTION_RUNGS, REGISTER_RANK),
    else_=ATTENTION_RUNGS,
)


def ledger_rank(row: Mapping[str, object]) -> int:
    """The pure half of `LEDGER_RANK`, run by the shared cases."""
    return min(register_rank(row), ATTENTION_RUNGS)


#: Oldest first: the order money moved through an account. The running
#: balance's window runs it ascending and every listing order ends on it
#: descending, so a running total is never computed in a different order than
#: its rows are drawn in. `id` last because a bulk import gives thousands of
#: rows one `created_at`, and offset pagination over a non-unique order skips
#: and repeats rows across pages.
DATE_TIEBREAK = (Transaction.date, Transaction.created_at, Transaction.id)
DATE_TIEBREAK_DESC = tuple(col.desc() for col in DATE_TIEBREAK)

#: The orders a listing pages in, as ORDER BY terms. One table so the API's
#: accepted values and the repository's orderings cannot name different sets.
#:
#: "amount" is largest first by size, either sign — the assistant's
#: `search_transactions` offered "sort rows by size" while the listing's
#: if/else had no such branch, so every such call came back by date.
ListingOrder = Literal["date", "register", "ledger", "amount"]
LISTING_ORDERS: dict[str, tuple[Any, ...]] = {
    "date": DATE_TIEBREAK_DESC,
    "register": (REGISTER_RANK, *DATE_TIEBREAK_DESC),
    "ledger": (LEDGER_RANK, *DATE_TIEBREAK_DESC),
    "amount": (func.abs(Transaction.amount).desc(), *DATE_TIEBREAK_DESC),
}
