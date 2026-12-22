import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from itertools import accumulate
from typing import Any, Literal

from sqlalchemy import Integer, and_, case, cast, func, not_, select, update

from igab.db.models import (
    Account,
    Category,
    Liability,
    LiabilityBalanceSnapshot,
    Transaction,
)
from igab.domain.bank_balance import DriftExplanation, as_of_date, explain_drift
from igab.domain.exceptions import InvariantViolation
from igab.repositories.base import BaseRepository
from igab.repositories.txn_filters import (
    AWAITING_APPROVAL,
    AWAITING_CATEGORY,
    BALANCE_ROW,
    BUDGET_MONTH,
    CARD_ACCOUNT,
    CASH_ACCOUNT,
    CLEARED,
    CLEARED_AHEAD_OF_BANK,
    EMERGENCY_FUND_ACCOUNT_SHAPE,
    IN_REVIEW_CLEARED,
    LIVE_ACCOUNT,
    NOT_DELETED,
    PARENT_ROW,
    PENDING_ROW,
    POSTED,
    anchor_ledger,
    awaiting_reconcile,
    not_future,
)
from igab.utils.clock import today_utc

LiabilityDisposition = Literal["keep", "delete"]


@dataclass(frozen=True)
class AccountAttention:
    """Rows waiting on an account: to file, to approve, still pending, and
    still to reconcile.

    Which rows count is txn_filters' (AWAITING_CATEGORY, AWAITING_APPROVAL,
    PENDING_ROW, awaiting_reconcile); how urgent that looks is the client's
    to draw (utils/accountAttention.ts, utils/reconcileAvailability.ts),
    since the server never decides it.
    """

    uncategorized: int = 0
    unapproved: int = 0
    pending: int = 0
    unreconciled: int = 0


#: Account type → the unmanaged liability kind that means the same thing.
#: Needed only when an account is deleted: its companion stops being able to
#: read a kind off the account and has to carry one itself again. Anything not
#: listed — the generic loan, other_liability, a custom type — becomes 'other',
#: which is what the unmanaged vocabulary has for "a debt".
_UNMANAGED_KIND: dict[str, str] = {
    "mortgage": "mortgage",
    "auto_loan": "auto",
    "student_loan": "student",
    "credit_card": "credit_card",
}


#: Why an account cannot count toward the emergency fund — see
#: `txn_filters.EMERGENCY_FUND_ACCOUNT_SHAPE` for the reason behind each term.
EMERGENCY_FUND_SHAPE_REFUSAL = (
    "Only an off-budget savings account can count toward the emergency fund: "
    "turn off On budget and turn on Counts as savings first. A budget account's "
    "money is already in your envelopes, and a loan is owed rather than held."
)


#: An open account with a bank link.
_LINKED = (
    Account.simplefin_account_id.isnot(None),
    Account.is_deleted == False,  # noqa: E712
    Account.is_closed == False,  # noqa: E712
)
#: One a sync takes as a target unasked: linked, and its sync is on. The one
#: definition — the sync chooses its targets by it, and the health check stops
#: counting an account's findings the moment it no longer holds.
_SYNCING = (*_LINKED, Account.simplefin_sync_enabled == True)  # noqa: E712


class AccountRepository(BaseRepository[Account]):
    model = Account

    async def get_all(self, budget_id: uuid.UUID, include_closed: bool = False) -> list[Account]:
        q = select(Account).where(
            Account.budget_id == budget_id,
            Account.is_deleted == False,  # noqa: E712
        )
        if not include_closed:
            q = q.where(Account.is_closed == False)  # noqa: E712
        q = q.order_by(Account.sort_order, Account.name)
        result = await self.session.execute(q)
        return list(result.scalars().all())

    async def _sums_by_account(
        self, account_ids: Sequence[uuid.UUID], *predicates: Any
    ) -> dict[uuid.UUID, Decimal]:
        """One grouped aggregate for many accounts, over `predicates`.

        The listing endpoint asked per account in a Python loop — three
        queries each, so sixteen accounts cost forty-nine round-trips and the
        cost grew with the account count. The predicates are the same shared
        constants either way, so the rule still has one home; only the number
        of statements changes.

        Every requested id appears in the result: an account with no matching
        rows contributes no group, and a missing key would read as "unknown"
        where the answer is zero.
        """
        if not account_ids:
            return {}
        result = await self.session.execute(
            select(
                Transaction.account_id,
                func.coalesce(func.sum(Transaction.amount), 0),
            )
            .where(Transaction.account_id.in_(account_ids), *predicates)
            .group_by(Transaction.account_id)
        )
        sums = {account_id: total for account_id, total in result.all()}
        return {account_id: sums.get(account_id, Decimal("0")) for account_id in account_ids}

    async def balances_for(
        self, account_ids: Sequence[uuid.UUID], *, as_of: date | None = None
    ) -> dict[uuid.UUID, Decimal]:
        """What these accounts hold, optionally as of the end of a past day.

        `as_of` is the same balance over the same rows with a date cutoff, not
        a different reading — which is why it is a parameter here rather than
        a second function that could come to disagree about what counts as a
        balance row. The emergency-fund coverage report walks it month by
        month.
        """
        cutoff = (not_future(as_of),) if as_of is not None else ()
        return await self._sums_by_account(account_ids, BALANCE_ROW, *cutoff)

    async def balances_through(
        self, budget_id: uuid.UUID, cutoffs: Sequence[date]
    ) -> dict[uuid.UUID, tuple[int, list[Decimal]]]:
        """Every live account's balance at the end of each day in `cutoffs`,
        with the index of the first cutoff the account has any row by.

        `balances_for(as_of=)` at many dates in one statement: the same rows
        (BALANCE_ROW) and the same bound (`not_future`), with each row placed
        on the first cutoff it falls on or before and the placings cumulated
        here. What comes back grows with accounts × cutoffs, never with the
        register — net worth history used to fetch every parent row in the
        budget to draw twelve points, and the Overview card beside it asked
        the same question through a second, hand-spelled query.

        An account with no row by a cutoff is absent there (its first index
        is later) rather than zero: an account opened in March is not a zero
        tile in February. `cutoffs` must ascend.
        """
        if not cutoffs:
            return {}
        if list(cutoffs) != sorted(cutoffs):
            raise ValueError("cutoffs must ascend")
        placed = case(*((not_future(day), i) for i, day in enumerate(cutoffs))).label("placed")
        rows = await self.session.execute(
            select(Transaction.account_id, placed, func.sum(Transaction.amount))
            .join(Account, Account.id == Transaction.account_id)
            .where(
                Account.budget_id == budget_id,
                LIVE_ACCOUNT,
                BALANCE_ROW,
                not_future(cutoffs[-1]),
            )
            .group_by(Transaction.account_id, placed)
        )
        firsts: dict[uuid.UUID, int] = {}
        deltas: dict[uuid.UUID, list[Decimal]] = {}
        for account_id, i, total in rows.all():
            deltas.setdefault(account_id, [Decimal("0")] * len(cutoffs))[i] += total
            firsts[account_id] = min(firsts.get(account_id, i), i)
        return {
            account_id: (firsts[account_id], list(accumulate(steps)))
            for account_id, steps in deltas.items()
        }

    async def cleared_balances_for(
        self, account_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        return await self._sums_by_account(account_ids, BALANCE_ROW, CLEARED)

    async def pending_balances_for(
        self, account_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        """Money the bank has authorised but not posted, per account.

        Not a slice of `balances_for`: PENDING_ROW and BALANCE_ROW are
        disjoint, because a pending amount is provisional and moves exactly
        once — at posting. So this never sums into the header's partition; it
        is reported beside it.
        """
        return await self._sums_by_account(account_ids, PENDING_ROW)

    async def unposted_cleared_for(
        self, account_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        """Cleared money the bank has not posted against, per account.

        A slice of `cleared_balances_for`, not a partition beside it: these
        rows ARE in the cleared balance, which is the point — it is the
        amount by which the ledger runs ahead of the bank's own figure. See
        txn_filters.CLEARED_AHEAD_OF_BANK and domain.bank_balance.

        Over BALANCE_ROW, as a slice must be. It summed CLEARED_AHEAD_OF_BANK
        alone, so a deleted row that had been cleared ahead of the bank —
        it keeps its bank id as a tombstone — went on "explaining" a gap the
        cleared balance no longer contained.
        """
        return await self._sums_by_account(account_ids, BALANCE_ROW, CLEARED_AHEAD_OF_BANK)

    async def in_review_cleared_for(
        self, account_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        """Cleared money a pending review holds beside the bank's own copy,
        per account. A slice of `cleared_balances_for`, like the unposted
        sum above and disjoint from it — see txn_filters.IN_REVIEW_CLEARED."""
        return await self._sums_by_account(account_ids, IN_REVIEW_CLEARED)

    async def get_anchor_ledger(self, account_id: uuid.UUID, as_of: date) -> Decimal:
        """What the bank's reported balance should equal on `as_of`, before
        any opening anchor — see txn_filters.anchor_ledger."""
        return (await self._sums_by_account([account_id], anchor_ledger(as_of)))[account_id]

    async def drift_for(
        self, accounts: Sequence[Account]
    ) -> dict[uuid.UUID, DriftExplanation | None]:
        """Each account's gap from its bank, and what accounts for it.

        The one place the facts are gathered. Four surfaces judge drift — the
        sync's fault line, the health badge, the account list and the account
        page — and each used to fetch the cleared balance, the unposted sum and
        the newest cleared date by hand before calling `explain_drift`, so a
        new fact had to be threaded through four copies or one surface would
        call a gap a fault that the others explained.

        Reads the bank's figure off the account row, which the sync writes
        before it asks. None for an account the bank has reported nothing for.
        """
        ids = [account.id for account in accounts]
        cleared = await self.cleared_balances_for(ids)
        unposted = await self.unposted_cleared_for(ids)
        in_review = await self.in_review_cleared_for(ids)
        newest = await self.newest_cleared_on_for(ids)
        return {
            account.id: explain_drift(
                account.simplefin_balance,
                cleared[account.id],
                unposted_cleared=unposted[account.id],
                in_review=in_review[account.id],
                balance_as_of=as_of_date(account.simplefin_balance_date),
                newest_cleared_on=newest[account.id],
            )
            for account in accounts
        }

    async def newest_cleared_on_for(
        self, account_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, date | None]:
        """The date of the newest cleared row, per account.

        Only ever compared against the bank's `balance-date`, to ask whether
        the reported balance is old enough that the ledger has moved past it.
        None for an account with no cleared rows at all, which is not a date
        to compare and must not read as one.
        """
        if not account_ids:
            return {}
        result = await self.session.execute(
            select(Transaction.account_id, func.max(Transaction.date))
            .where(Transaction.account_id.in_(account_ids), BALANCE_ROW, CLEARED)
            .group_by(Transaction.account_id)
        )
        newest = {account_id: value for account_id, value in result.all()}
        return {account_id: newest.get(account_id) for account_id in account_ids}

    async def attention_counts_for(
        self, account_ids: Sequence[uuid.UUID], as_of: date
    ) -> dict[uuid.UUID, AccountAttention]:
        """What is waiting on each account, in one grouped SELECT.

        The same row predicates the review banner splits (AWAITING_CATEGORY,
        AWAITING_APPROVAL) plus the pending rows on their way in, so the
        sidebar's dot and the banner inside the account cannot describe two
        different sets. No on-budget check: AWAITING_CATEGORY carries
        `ON_BUDGET_ACCOUNT`, so an off-budget account files nothing.

        `as_of` bounds only the reconcile tally (`awaiting_reconcile`): a
        statement cannot carry a row dated tomorrow. The other three count
        what the register shows, whenever it is dated.
        """
        if not account_ids:
            return {}

        def tally(cond):
            return func.coalesce(func.sum(cast(case((cond, 1), else_=0), Integer)), 0)

        result = await self.session.execute(
            select(
                Transaction.account_id,
                tally(AWAITING_CATEGORY),
                tally(AWAITING_APPROVAL),
                tally(PENDING_ROW),
                tally(awaiting_reconcile(as_of)),
            )
            .where(Transaction.account_id.in_(account_ids))
            .group_by(Transaction.account_id)
        )
        counts = {
            account_id: AccountAttention(uncategorized=c, unapproved=a, pending=p, unreconciled=r)
            for account_id, c, a, p, r in result.all()
        }
        return {
            account_id: counts.get(account_id, AccountAttention()) for account_id in account_ids
        }

    async def require_emergency_fund_shape(self, account_id: uuid.UUID) -> None:
        """Refuse an emergency-fund flag on an account of the wrong shape.

        Asked of the row as written — after the same request's other fields —
        through `EMERGENCY_FUND_ACCOUNT_SHAPE`, the predicate the fund's
        readers use, so the refusal and the readers cannot disagree. The
        caller writes inside a savepoint and lets this raise out of it.
        """
        allowed = (
            await self.session.execute(
                select(EMERGENCY_FUND_ACCOUNT_SHAPE).where(Account.id == account_id)
            )
        ).scalar_one_or_none()
        if not allowed:
            raise InvariantViolation(EMERGENCY_FUND_SHAPE_REFUSAL)

    async def get_balance(self, account_id: uuid.UUID) -> Decimal:
        return (await self.balances_for([account_id]))[account_id]

    async def get_pending_balance(self, account_id: uuid.UUID) -> Decimal:
        """The pending total for one account — see `pending_balances_for`."""
        return (await self.pending_balances_for([account_id]))[account_id]

    async def get_cleared_balance(self, account_id: uuid.UUID) -> Decimal:
        """The confirmed part of `get_balance`, over the same rows.

        No date cutoff, on purpose: this is one term of the header's
        partition (balance = cleared + uncleared), and cutting only this term
        would relabel a future-dated cleared row as uncleared rather than
        excluding it. Reconciliation asks a narrower question and adds
        `not_future` itself — see that function for why the two differ.
        """
        return (await self.cleared_balances_for([account_id]))[account_id]

    async def get_unposted_cleared(self, account_id: uuid.UUID) -> Decimal:
        """One account's `unposted_cleared_for`."""
        return (await self.unposted_cleared_for([account_id]))[account_id]

    async def get_newest_cleared_on(self, account_id: uuid.UUID) -> date | None:
        """One account's `newest_cleared_on_for`."""
        return (await self.newest_cleared_on_for([account_id]))[account_id]

    async def get_attention(self, account_id: uuid.UUID) -> AccountAttention:
        """One account's `attention_counts_for`, as of today."""
        return (await self.attention_counts_for([account_id], today_utc()))[account_id]

    async def sum_on_budget_balance(self, budget_id: uuid.UUID, as_of: date) -> Decimal:
        """The budget's cash as of the end of a day — the balance term of
        Ready to Assign.

        Closed accounts are IN. Closing an account moves no money: its
        transactions stay, its categorized history stays in the envelopes, so
        leaving its balance out changed Ready to Assign by exactly that
        balance with no transaction to show for it. The import flow offers to
        close every dormant account, which made this the largest single
        distortion on a real multi-year import.

        Bounded to `as_of` (the viewed month's end). Category activity is
        bounded to the month — a row dated next month reaches no envelope
        until then — so an unbounded balance let a future-dated mortgage
        payment lower today's Ready to Assign with nothing to explain it.
        The account header's working balance is deliberately NOT bounded
        (`get_balance`; see `not_future`): a register shows what it holds.

        Cards are OUT (`CASH_ACCOUNT`): an on-budget liability's debt does
        not net against cash. It lives beside the card's envelope,
        and the only way a card moves Ready to Assign is money assigned to
        it — see domain/cards.py for the model.
        """
        result = await self.session.execute(
            select(func.coalesce(func.sum(Transaction.amount), 0))
            .select_from(Transaction)
            .join(Account, Account.id == Transaction.account_id)
            .where(
                Account.budget_id == budget_id,
                CASH_ACCOUNT,  # carries LIVE_ACCOUNT — deleted accounts out
                BALANCE_ROW,
                not_future(as_of),
            )
        )
        return Decimal(str(result.scalar_one()))

    async def card_balances(self, budget_id: uuid.UUID, as_of: date) -> dict[uuid.UUID, Decimal]:
        """Each card's balance through `as_of` — what is owed, as a negative,
        for the budget's card section. Same predicates and bound as the cash
        sum, so the two partition the on-budget balance exactly. Closed cards
        are IN for the same reason closed cash accounts are: closing moves no
        money. Cards with no rows simply do not appear."""
        result = await self.session.execute(
            select(Transaction.account_id, func.coalesce(func.sum(Transaction.amount), 0))
            .select_from(Transaction)
            .join(Account, Account.id == Transaction.account_id)
            .where(
                Account.budget_id == budget_id,
                CARD_ACCOUNT,  # carries LIVE_ACCOUNT — deleted accounts out
                BALANCE_ROW,
                not_future(as_of),
            )
            .group_by(Transaction.account_id)
        )
        return {account_id: Decimal(str(total)) for account_id, total in result.all()}

    async def card_balances_by_month(
        self, budget_id: uuid.UUID, as_of: date
    ) -> dict[uuid.UUID, dict[date, Decimal]]:
        """`card_balances`, kept per month: {card: {month_start: signed net}}.

        The card timeline needs the balance BESIDE each month of the reserve —
        `card_position` at a month is meaningless against today's balance.
        Same predicates and same bound as `card_balances`, grouped by month
        instead of summed, so the series always totals that figure.

        Grouped by `BUDGET_MONTH`, the bucket the reserve's legs use: a late
        charge dated in the anchor month counts in the import month on both
        sides of the row, or the timeline would show B's reservations beside
        a balance that moved a month earlier. Summing the months through B−1
        is also how the reserve identity reads a card's balance at the anchor
        (`BudgetService.get_budget_summary`'s `balance_at_anchor`).
        """
        rows = (
            select(Transaction.account_id, Transaction.amount, BUDGET_MONTH.label("month"))
            .select_from(Transaction)
            .join(Account, Account.id == Transaction.account_id)
            .where(
                Account.budget_id == budget_id,
                CARD_ACCOUNT,  # carries LIVE_ACCOUNT — deleted accounts out
                BALANCE_ROW,
                not_future(as_of),
            )
            .subquery()
        )
        result = await self.session.execute(
            select(
                rows.c.account_id, rows.c.month, func.coalesce(func.sum(rows.c.amount), 0)
            ).group_by(rows.c.account_id, rows.c.month)
        )
        out: dict[uuid.UUID, dict[date, Decimal]] = {}
        for account_id, month_value, total in result.all():
            out.setdefault(account_id, {})[month_value] = Decimal(str(total))
        return out

    async def card_month_flows(
        self, budget_id: uuid.UUID, month_start: date, month_end: date
    ) -> dict[uuid.UUID, tuple[Decimal, Decimal, Decimal]]:
        """Each card's charges, inflows and still-pending net inside one month,
        as `(charges, inflows, pending)` — charges negative, inflows positive,
        so the first pair sums to the month's move in the balance.

        Same predicates and same upper bound as `card_balances`, one month wide
        instead of open-ended: the two have to agree about which rows count, or
        a month's net would not reconcile against the balances either side of
        it. Cards with no rows that month simply do not appear.

        Deliberately the card's own ledger, not the reserve's legs. `payments`
        is paired transfers from cash; `inflows` here is every credit — refunds,
        rewards, someone else paying the bill, and a payment whose transfer leg
        was never paired. The gap between the two is the diagnostic.

        **`pending` is the named half of a deliberate divergence.** `POSTED`
        keeps provisional rows out of every money aggregate, so this panel and
        the balance beside it agree with each other — and both disagree with
        the register, which shows a pending row the moment the bank mentions
        it. A real card read `charged 2,400` against a register the user
        counted at `2,700`, with nothing on screen accounting for the gap.
        Reporting it is what keeps the divergence bounded rather than silent;
        it is NOT added to the other two, which stay posted-only.

        One query, so the three can never be taken over different row sets:
        the WHERE keeps every live parent row in the month and `POSTED` moves
        into the case expressions.
        """
        out = and_(POSTED, Transaction.amount < 0)
        into = and_(POSTED, Transaction.amount > 0)
        charges = func.sum(case((out, Transaction.amount), else_=0))
        inflows = func.sum(case((into, Transaction.amount), else_=0))
        pending = func.sum(case((not_(POSTED), Transaction.amount), else_=0))
        result = await self.session.execute(
            select(
                Transaction.account_id,
                func.coalesce(charges, 0),
                func.coalesce(inflows, 0),
                func.coalesce(pending, 0),
            )
            .select_from(Transaction)
            .join(Account, Account.id == Transaction.account_id)
            .where(
                Account.budget_id == budget_id,
                CARD_ACCOUNT,
                NOT_DELETED,
                PARENT_ROW,
                # The month's own rows by the reserve's bucket — a late charge
                # dated in the anchor month is charged in the import month,
                # where its reservation is (`txn_filters.BUDGET_MONTH`).
                BUDGET_MONTH == month_start,
                not_future(month_end),
            )
            .group_by(Transaction.account_id)
        )
        return {
            account_id: (Decimal(str(charged)), Decimal(str(received)), Decimal(str(unposted)))
            for account_id, charged, received, unposted in result.all()
        }

    async def soft_delete(
        self, id: uuid.UUID, *, liability_disposition: LiabilityDisposition = "keep"
    ) -> None:
        """Remove the account, and decide what becomes of the debt it tracked.

        `keep` (the default, and the non-destructive branch) converts the
        companion liability from managed to unmanaged: the debt still exists,
        so it keeps its APR, its payment history and its balance, and only
        stops deriving that balance from a ledger that is going away. `delete`
        removes both.

        The balance has to be frozen BEFORE the transactions are soft-deleted —
        an unmanaged liability reads `manual_balance`, and computing it after
        would freeze a zero.
        """
        frozen_balance: Decimal | None = None
        history: list[tuple[date, Decimal]] = []
        companion = (
            await self.session.execute(
                select(Liability).where(
                    Liability.linked_account_id == id,
                    Liability.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if companion is not None and liability_disposition == "keep":
            frozen_balance = max(Decimal("0"), -(await self.get_balance(id)))
            history = await self._owed_history(id)

        await self.session.execute(
            update(Transaction)
            .where(Transaction.account_id == id, Transaction.is_deleted == False)  # noqa: E712
            .values(is_deleted=True)
        )
        # The FK's ON DELETE SET NULL only fires on hard deletes; a soft-deleted
        # account must not leave its envelope pointing at it.
        await self.session.execute(
            update(Category).where(Category.linked_account_id == id).values(linked_account_id=None)
        )

        if companion is not None:
            if liability_disposition == "delete":
                companion.is_deleted = True
            else:
                companion.linked_account_id = None
                companion.manual_balance = frozen_balance
                # Carry the curve across, not just today's number. Net worth
                # HISTORY reads an unmanaged liability from its snapshots, and
                # a converted one has none — so without this the debt vanishes
                # from every past point while today's stays right, drawing a
                # cliff into the chart that never happened. `manual_balance`
                # alone only fixes the latest point.
                # A liability that was unmanaged before it was linked may still
                # hold snapshots of its own, and (liability_id, date) is
                # unique — its own record wins over a reconstructed one.
                existing_dates = set(
                    (
                        await self.session.execute(
                            select(LiabilityBalanceSnapshot.date).where(
                                LiabilityBalanceSnapshot.liability_id == companion.id
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                for point_date, owed in history:
                    if point_date in existing_dates:
                        continue
                    self.session.add(
                        LiabilityBalanceSnapshot(
                            liability_id=companion.id,
                            date=point_date,
                            balance=owed,
                            source="initial",
                        )
                    )
                # An unmanaged liability has to answer "what kind of debt?" on
                # its own now — the account that was answering is going.
                # Derived from the account, NOT from whatever the column
                # happens to hold: while linked, that value was ignored by
                # definition, so it is not evidence of anything. Companions
                # created by the c1d9f4b26a83 backfill carry a coarse 'other'
                # from before the kind became derived — preferring it would
                # turn a mortgage into "Other" on the way out. The stored value
                # is the fallback only when there is no account left to ask.
                account = await self.get(id)
                derived = _UNMANAGED_KIND.get(account.account_type, "other") if account else None
                companion.liability_type = derived or companion.liability_type or "other"
            await self.session.flush()

        await super().soft_delete(id)

    async def _owed_history(self, account_id: uuid.UUID) -> list[tuple[date, Decimal]]:
        """Monthly owed-balance points for a liability account's whole ledger.

        Mirrors LiabilityService.get_balance_history's managed branch — same
        monthly cumulation, same negation, same floor at zero — so a converted
        liability's chart is the one the account was already drawing. Read
        through TransactionRepository rather than reimplemented, because
        "how much did this account move this month" has PARENT_ROW and POSTED
        semantics that must not drift between the two.

        Months with no activity are skipped: the snapshot lookup is a step
        function that holds the last value, so a gap is not a hole.
        """
        from igab.repositories.transaction_repo import TransactionRepository

        by_month = await TransactionRepository(self.session).sum_by_account_by_month(
            account_id, end_date=date.today()
        )
        points: list[tuple[date, Decimal]] = []
        running = Decimal("0")
        for month in sorted(by_month):
            running += by_month[month]
            points.append((month, max(Decimal("0"), -running)))
        return points

    async def get_by_simplefin_id(self, budget_id: uuid.UUID, simplefin_id: str) -> Account | None:
        result = await self.session.execute(
            select(Account).where(
                Account.budget_id == budget_id,
                Account.simplefin_account_id == simplefin_id,
                Account.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalar_one_or_none()

    async def get_linked_simplefin_accounts(self, budget_id: uuid.UUID) -> list[Account]:
        """The open bank-linked accounts, sync on or off — what a sync of
        one named account chooses from."""
        result = await self.session.execute(
            select(Account).where(Account.budget_id == budget_id, *_LINKED)
        )
        return list(result.scalars().all())

    async def get_syncing(self, budget_id: uuid.UUID) -> list[Account]:
        """The accounts a sync of the whole budget takes as targets: linked,
        open, sync on. The health check counts an account's findings only
        while it is one of these (`domain.sync_attention.current_findings`),
        since no run will cover any other account again."""
        result = await self.session.execute(
            select(Account)
            .where(Account.budget_id == budget_id, *_SYNCING)
            .order_by(Account.sort_order, Account.name, Account.id)
        )
        return list(result.scalars().all())

    async def get_syncing_for_connection(self, connection_id: uuid.UUID) -> list[Account]:
        """The open accounts a bank connection serves whose sync is on — the
        accounts a `con.auth` on that connection can be about
        (`domain.sync_window.accounts_behind_lapse`). Ordered, so the ids a
        run records and the health check serves come out the same way."""
        result = await self.session.execute(
            select(Account)
            .where(Account.simplefin_connection_id == connection_id, *_SYNCING)
            .order_by(Account.sort_order, Account.name, Account.id)
        )
        return list(result.scalars().all())

    async def claim_unrouted_links(self, budget_id: uuid.UUID, connection_id: uuid.UUID) -> None:
        """Every bank-linked account of the budget that names no connection
        is served by this one. The caller has established that it is the
        budget's only connection — see `SimpleFINService.claim_for_sole`."""
        await self.session.execute(
            update(Account)
            .where(
                Account.budget_id == budget_id,
                Account.simplefin_account_id.isnot(None),
                Account.simplefin_connection_id.is_(None),
            )
            .values(simplefin_connection_id=connection_id)
        )
        await self.session.flush()

    async def get_sync_status(self, budget_id: uuid.UUID) -> list[Account]:
        """Return all accounts with SimpleFIN link info for sidebar status display."""
        result = await self.session.execute(
            select(Account).where(
                Account.budget_id == budget_id,
                Account.simplefin_account_id.isnot(None),
                Account.is_deleted == False,  # noqa: E712
            )
        )
        return list(result.scalars().all())
