import uuid
from collections.abc import Collection, Mapping, Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    Integer,
    Select,
    and_,
    case,
    cast,
    func,
    insert,
    literal,
    literal_column,
    or_,
    select,
    update,
)
from sqlalchemy.orm import with_expression
from sqlalchemy.sql.selectable import Subquery

from igab.db.models import (
    Account,
    Category,
    CategoryGroup,
    Liability,
    Payee,
    Transaction,
)
from igab.domain.activity_class import (
    ACTIVITY_CLASS,
    COMMITTED_ROW,
    COST_OF_LIVING_CLASSES,
    DISCRETIONARY_ROW,
    DISPENSABLE_ROW,
    ESSENTIAL_ROW,
    NON_ESSENTIAL_DEBT_OUTFLOW,
    TIER_TAG_KEYS,
    ActivityClass,
    NecessityTier,
    apply_class_joins,
    basis_is_chosen,
    counted_class_filter,
    tier_scope,
)
from igab.domain.category_guess import HISTORY_LIMIT, HistoryRow
from igab.domain.dates import month_start
from igab.repositories.base import BaseRepository
from igab.repositories.category_filters import (
    IS_CATEGORIZABLE,
    IS_SINKING_FUND,
    LIVE_CATEGORY,
    NOT_ARCHIVED_ANYWHERE,
    tagged_category_ids,
)
from igab.repositories.txn_filters import (
    AI_NEEDS_REVIEW,
    AWAITING_APPROVAL,
    AWAITING_CATEGORY,
    BALANCE_ROW,
    BANK_AMOUNT,
    BANK_DATE,
    BANK_UNLINKED,
    BUDGET_MONTH,
    CARD_PAYMENT_FROM_CASH,
    CARD_RESERVING_ROW,
    CASH_FLOW_ROW,
    CLASS_TOTAL_ROW,
    COUNTERPART_ACCOUNT_ID,
    DATE_TIEBREAK,
    DEBT_INTEREST_ROW,
    IN_SINKING_FUND,
    LATE_ARRIVAL,
    LEAF,
    LISTING_ORDERS,
    LOAN_PAYMENT_ROW,
    MATCHABLE_ROW,
    NEEDS_APPROVAL,
    NEEDS_CATEGORY,
    NEEDS_FILING,
    NOT_DELETED,
    NOT_RECONCILED,
    ON_BUDGET_ACCOUNT,
    ON_CARD_ACCOUNT,
    PAIRABLE_LEG,
    PARENT_ROW,
    PAYEE_OF_RECORD,
    PAYEE_OF_RECORD_ID,
    PLAIN_DEPOSIT_ROW,
    POSTED,
    PREDATES_IMPORT,
    PROVISIONALLY_LINKED,
    PURCHASE_ID,
    SPENDING_ROW,
    UNCLAIMED_BANK_ROW,
    UNCLAIMED_CARD_ROW,
    UNPAIRED_TRANSFER_LEG,
    USER_ROW_ON_HOLD,
    ListingOrder,
    join_split_parent,
    linked_to_a_hold,
    on_alias,
    opening_position,
    orphaned_link,
    posted_bank_link,
    sync_created_pending,
    user_row_linked_to_hold,
)
from igab.repositories.txn_query import (
    GroupedTotals,
    TransactionFilters,
    build_where,
    grouped_totals,
)

if TYPE_CHECKING:
    pass


#: One transaction's date bucketed to its month, and the reassembly of that
#: bucket back into a `date`. Written out eight times in this file before it
#: was named — every monthly aggregate the budget reads is built from it, so a
#: copy that dropped the `cast` (Postgres returns `extract` as numeric) or
#: reassembled to a day other than the first would put a month's money in the
#: wrong bucket, silently, in exactly one report.
#:
#: Local to this module on purpose: every call site is here, and moving it to
#: `txn_filters` would widen the rule's footprint for no caller.
#:
#: The CALENDAR bucket — for the sums that answer when money moved (cash flow,
#: liabilities). The envelope, card and carryover sums group by
#: `txn_filters.BUDGET_MONTH` instead (`by_budget_month`), which moves a late
#: arrival into the import month.
TXN_YEAR = cast(func.extract("year", Transaction.date), Integer)
TXN_MONTH = cast(func.extract("month", Transaction.date), Integer)


def month_of(row) -> date:
    """The month a grouped row belongs to, from `TXN_YEAR` / `TXN_MONTH`."""
    return date(row["yr"], row["mo"], 1)


def by_budget_month(*columns, where) -> Subquery:
    """The rows `where` selects, each with its `BUDGET_MONTH` as `month`, as a
    subquery to group over.

    Grouped from outside rather than by repeating the expression: it carries
    correlated subqueries, and a GROUP BY Postgres has to match against the
    select list expression by expression is a fragile thing to lean on for
    the bucket every envelope sums.
    """
    return select(*columns, BUDGET_MONTH.label("month")).where(*where).subquery()


class TransactionRepository(BaseRepository[Transaction]):
    model = Transaction

    @staticmethod
    def with_computed(stmt: Select[tuple[Transaction]]) -> Select[tuple[Transaction]]:
        """Load every served computed field on a statement selecting Transaction.

        Every path that serializes a `TransactionResponse` has to go through
        here. One helper for all of them, so a new computed field cannot be
        forgotten on some listing path.

        `needs_category` is required in the schema, so a path that skips this
        raises rather than reporting an unfiled row as filed — the failure
        direction that matters when the number is a count of work the user
        still owes. `counterpart_account_id` is nullable (a plain transaction
        has none), so it cannot fail loudly the same way; the checklist suite
        in test_transfer_counterpart.py sweeps the serializing paths instead.
        `payee_of_record_id` is nullable for the same reason and swept by
        test_split_leg_payee.py.
        """
        return stmt.options(
            with_expression(Transaction.needs_category, NEEDS_CATEGORY),
            with_expression(Transaction.counts_in_month, BUDGET_MONTH),
            with_expression(Transaction.predates_import, PREDATES_IMPORT),
            with_expression(Transaction.counterpart_account_id, COUNTERPART_ACCOUNT_ID),
            with_expression(Transaction.payee_of_record_id, PAYEE_OF_RECORD_ID),
            with_expression(Transaction.awaiting_approval, NEEDS_APPROVAL),
            with_expression(Transaction.awaiting_category, NEEDS_FILING),
            with_expression(Transaction.bank_pending, USER_ROW_ON_HOLD),
        )

    async def get(self, id: uuid.UUID) -> Transaction | None:
        # Overrides BaseRepository.get to carry needs_category. populate_existing
        # is load-bearing: after a flush the row is already in the identity map,
        # and SQLAlchemy leaves a with_expression attribute unset on an object
        # it has seen before — which would surface as None on exactly the
        # create/update responses, and only those.
        stmt = self.with_computed(
            select(Transaction).where(Transaction.id == id, NOT_DELETED)
        ).execution_options(populate_existing=True)
        return (await self.session.execute(stmt)).scalar_one_or_none()

    async def refresh(self, txn: Transaction) -> None:
        """Reload post-flush state, keeping `needs_category` populated.

        `Session.refresh()` takes no loader options, so it reloads the columns
        and silently drops the with_expression value — the row then serializes
        as None and the endpoint 500s. Re-selecting with the option costs the
        same single round trip and cannot lose it.

        No is_deleted filter: this refreshes an object already in hand, and a
        soft-deleted row still has to be snapshot-able for the change log.
        """
        stmt = self.with_computed(
            select(Transaction).where(Transaction.id == txn.id)
        ).execution_options(populate_existing=True)
        await self.session.execute(stmt)

    async def create(self, **kwargs: Any) -> Transaction:
        # Same round-trip count as the base implementation — it ends in a
        # refresh(), which is also a SELECT. This one just asks for the
        # expression too.
        obj = Transaction(**kwargs)
        self.session.add(obj)
        await self.session.flush()
        return await self.get_or_raise(obj.id)

    async def get_for_account(
        self,
        account_id: uuid.UUID,
        limit: int = 100,
        offset: int = 0,
        start_date: date | None = None,
        end_date: date | None = None,
        search: str | None = None,
        cleared: str | None = None,
        exclude_cleared: str | None = None,
        unreconciled: bool = False,
        uncategorized: bool = False,
        unapproved: bool = False,
        is_or_mode: bool = False,
        category_ids: list[uuid.UUID] | None = None,
        payee_ids: list[uuid.UUID] | None = None,
        amount_min: float | None = None,
        amount_max: float | None = None,
        has_attachment: bool | None = None,
        direction: str | None = None,
        is_transfer: bool | None = None,
        unpaired_transfers: bool = False,
    ) -> list[Transaction]:
        """One account's register, in the ladder's order.

        A view of `list_for_budget`, not a second listing: this was a copy of
        `build_where`'s clause and the ladder's ORDER BY, and the copy had
        already drifted — `payee_ids` was read by truthiness, so a scope that
        named no payees listed every row instead of none.
        """
        budget_id = await self.session.scalar(
            select(Account.budget_id).where(Account.id == account_id)
        )
        if budget_id is None:
            return []
        rows, _, _ = await self.list_for_budget(
            budget_id,
            account_ids=[account_id],
            order="register",
            limit=limit,
            offset=offset,
            start_date=start_date,
            end_date=end_date,
            search=search,
            cleared=cleared,
            exclude_cleared=exclude_cleared,
            unreconciled=unreconciled,
            uncategorized=uncategorized,
            unapproved=unapproved,
            is_or_mode=is_or_mode,
            category_ids=category_ids,
            payee_ids=payee_ids,
            amount_min=amount_min,
            amount_max=amount_max,
            has_attachment=has_attachment,
            direction=direction,
            is_transfer=is_transfer,
            unpaired_transfers=unpaired_transfers,
        )
        return rows

    async def list_for_budget(
        self,
        budget_id: uuid.UUID,
        *,
        start_date: date | None = None,
        end_date: date | None = None,
        budget_month: date | None = None,
        search: str | None = None,
        category_ids: list[uuid.UUID] | None = None,
        payee_ids: list[uuid.UUID] | None = None,
        account_ids: list[uuid.UUID] | None = None,
        scope: str = "parent",
        posted_only: bool = False,
        cash_flow_only: bool = False,
        on_budget_only: bool = False,
        activity_classes: list[str] | None = None,
        necessity_tier: NecessityTier | None = None,
        discretionary: bool = False,
        dispensable: bool = False,
        plan_spent: bool = False,
        card_reserving: bool = False,
        direction: str | None = None,
        day_of_week: int | None = None,
        cleared: str | None = None,
        exclude_cleared: str | None = None,
        unreconciled: bool = False,
        uncategorized: bool = False,
        no_category: bool = False,
        unapproved: bool = False,
        is_or_mode: bool = False,
        amount_min: float | None = None,
        amount_max: float | None = None,
        has_attachment: bool | None = None,
        is_transfer: bool | None = None,
        unpaired_transfers: bool = False,
        order: ListingOrder = "date",
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[Transaction], int, Decimal]:
        """Budget-wide listing for report drill-downs and the all-accounts register.

        scope="leaf" selects category-carrying rows (split children included,
        parents excluded); scope="parent" selects account-balance rows. The
        count/sum aggregate runs over the same predicate as the page query so
        callers can reconcile a paginated list against report totals.

        `uncategorized` is the register's filter: NEEDS_CATEGORY, the badge's
        rule, which leaves out rows before an account's budget start and rows
        on tracking accounts. `no_category` is a report bucket defined by the
        absence of a category — the Sankey's Uncategorized node counts those
        rows, so its drill must list them.

        `order` is a key of `LISTING_ORDERS`: "register" pages the state
        ladder, "ledger" the attention rungs then pure date (a register with a
        running balance), "date" plain date-desc.
        """
        # The clause itself lives in txn_query.build_where, because the
        # grouped rollup behind `query_transactions` has to filter rows the
        # same way this does. Two copies of ninety lines of split-leg and
        # tier-scope handling would not stay the same for a month.
        necessity_where = None
        if necessity_tier is not None:
            necessity_where, _ = await self._necessity_scope(budget_id, necessity_tier, None)
        parts = build_where(
            budget_id,
            TransactionFilters(
                start_date=start_date,
                end_date=end_date,
                budget_month=budget_month,
                search=search,
                category_ids=category_ids,
                payee_ids=payee_ids,
                account_ids=account_ids,
                posted_only=posted_only,
                cash_flow_only=cash_flow_only,
                on_budget_only=on_budget_only,
                activity_classes=activity_classes,
                necessity_tier=necessity_tier,
                discretionary=discretionary,
                dispensable=dispensable,
                plan_spent=plan_spent,
                card_reserving=card_reserving,
                direction=direction,
                day_of_week=day_of_week,
                cleared=cleared,
                exclude_cleared=exclude_cleared,
                unreconciled=unreconciled,
                uncategorized=uncategorized,
                no_category=no_category,
                unapproved=unapproved,
                is_or_mode=is_or_mode,
                amount_min=amount_min,
                amount_max=amount_max,
                has_attachment=has_attachment,
                is_transfer=is_transfer,
                unpaired_transfers=unpaired_transfers,
            ),
            scope=scope,
            necessity_where=necessity_where,
        )
        where = parts.where

        rows_q = self.with_computed(select(Transaction))
        totals_q = select(func.count(), func.coalesce(func.sum(Transaction.amount), 0)).select_from(
            Transaction
        )
        if parts.class_joins:
            # Only when the filter is in play: these are four LEFT JOINs, and
            # the ordinary register listing has no reason to pay for them.
            rows_q = apply_class_joins(rows_q)
            totals_q = apply_class_joins(totals_q)
        if parts.payee_join:
            rows_q = rows_q.outerjoin(Payee, Transaction.payee_id == Payee.id)
            totals_q = totals_q.outerjoin(Payee, Transaction.payee_id == Payee.id)
        if parts.split_parent_join:
            rows_q = join_split_parent(rows_q)
            totals_q = join_split_parent(totals_q)
        rows_q = rows_q.where(*where).order_by(*LISTING_ORDERS[order]).limit(limit).offset(offset)
        totals_q = totals_q.where(*where)

        rows = list((await self.session.execute(rows_q)).scalars().all())
        total_count, total_amount = (await self.session.execute(totals_q)).one()
        return rows, int(total_count), Decimal(total_amount)

    async def grouped_totals(
        self,
        budget_id: uuid.UUID,
        *,
        group_by: str,
        aggregate: str = "sum",
        filters: "TransactionFilters | None" = None,
        order: str = "value",
        limit: int | None = None,
    ) -> GroupedTotals:
        """Roll rows up by one dimension, over the same clause the listing uses.

        Here rather than in `txn_query` because resolving a necessity tier
        needs a session and five other methods on this class already do it;
        the query itself is built there, where the vocabulary lives — the
        default and ceiling on `limit` too (`txn_query.group_limit`).
        """
        f = filters or TransactionFilters()
        necessity_where = None
        if f.necessity_tier is not None:
            necessity_where, _ = await self._necessity_scope(budget_id, f.necessity_tier, None)
        return await grouped_totals(
            self.session,
            budget_id,
            group_by=group_by,
            aggregate=aggregate,
            filters=f,
            necessity_where=necessity_where,
            order=order,
            limit=limit,
        )

    async def count_pending_review_for_account(self, account_id: uuid.UUID) -> dict:
        """Count transactions needing attention for a single account, with breakdown."""
        return await self._count_pending_review(Transaction.account_id == account_id)

    async def count_pending_review(self, budget_id: uuid.UUID) -> dict:
        """Count transactions needing attention: unapproved and/or uncategorized, with breakdown."""
        return await self._count_pending_review(Transaction.budget_id == budget_id)

    async def count_ai_needs_review(self, budget_id: uuid.UUID) -> int:
        """How many AI-created transactions are still waiting to be reviewed.

        Counts transactions rather than jobs on purpose: a job whose
        transaction was deleted must not keep a badge lit, and the AI pipeline
        already tracks that case separately (transaction_removed).

        The population is `AI_NEEDS_REVIEW`, and it is spelled once: the job
        rows the AI Activity page files under "Needs your approval" are chosen
        by that same expression, so this number and that list cannot describe
        two different sets.
        """
        result = await self.session.execute(
            select(func.count())
            .select_from(Transaction)
            .where(Transaction.budget_id == budget_id, AI_NEEDS_REVIEW)
        )
        return result.scalar_one() or 0

    async def _count_pending_review(self, scope) -> dict:
        # Which rows are work is AWAITING_APPROVAL / AWAITING_CATEGORY's
        # question, answered once in txn_filters for every count that asks it
        # (this banner, the budget badge, the sidebar's per-account dot). This
        # only scopes them and splits the overlap.
        needs_category = AWAITING_CATEGORY
        unapproved = AWAITING_APPROVAL

        result = await self.session.execute(
            select(
                func.sum(cast(case((and_(unapproved, needs_category), 1), else_=0), Integer)).label(
                    "both"
                ),
                func.sum(
                    cast(case((and_(unapproved, ~needs_category), 1), else_=0), Integer)
                ).label("unapproved_only"),
                func.sum(
                    cast(case((and_(~unapproved, needs_category), 1), else_=0), Integer)
                ).label("uncategorized_only"),
            ).where(scope, or_(unapproved, needs_category))
        )
        row = result.one()
        both = row.both or 0
        unapproved_only = row.unapproved_only or 0
        uncategorized_only = row.uncategorized_only or 0
        return {
            "unapproved_only": unapproved_only,
            "uncategorized_only": uncategorized_only,
            "both": both,
            "total": unapproved_only + uncategorized_only + both,
            "unapproved": unapproved_only + both,
            "uncategorized": uncategorized_only + both,
        }

    async def get_splits(self, parent_id: uuid.UUID) -> list[Transaction]:
        """A parent's live lines, oldest first (new lines append). Carries the
        served fields: this is what the split endpoints serialize."""
        return (await self.get_splits_for([parent_id])).get(parent_id, [])

    async def get_splits_for(
        self, parent_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, list[Transaction]]:
        """Each parent's live lines, oldest first, keyed by parent id.

        The one query behind `get_splits` too, so the register's "show split
        lines" view and the split editor cannot disagree about which lines a
        split has or the order they come in. A parent with no live lines has
        no key. Unscoped: callers pass ids already checked against a budget.
        """
        if not parent_ids:
            return {}
        result = await self.session.execute(
            self.with_computed(select(Transaction))
            .where(
                Transaction.parent_transaction_id.in_(parent_ids),
                Transaction.is_deleted == False,  # noqa: E712
            )
            .order_by(Transaction.created_at, Transaction.id)
        )
        lines: dict[uuid.UUID, list[Transaction]] = {}
        for line in result.scalars().all():
            # A row selected by parent_transaction_id IN (...) has one.
            assert line.parent_transaction_id is not None
            lines.setdefault(line.parent_transaction_id, []).append(line)
        return lines

    async def running_balances(
        self, account_id: uuid.UUID, txn_ids: Sequence[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        """The account's balance as of each of `txn_ids`, for a register column.

        A window over the account's WHOLE ledger, then narrowed to the page —
        not a cumulative sum of the rows on screen. That matters twice over: a
        page is a window onto the newest rows, so summing it would start from
        an arbitrary point, and any filter would silently make every figure
        wrong while still looking like a balance.

        Ordered by `DATE_TIEBREAK`, the tiebreak every listing order ends on,
        because a running total in a different order than the rows are drawn
        in is nonsense that reads as arithmetic.

        `BALANCE_ROW` excludes pending rows, so they are absent rather than
        zero: a row the bank has not posted has not moved the balance, and
        saying so is the honest answer.
        """
        if not txn_ids:
            return {}
        running = func.sum(Transaction.amount).over(order_by=DATE_TIEBREAK)
        ledger = (
            select(Transaction.id.label("id"), running.label("running"))
            .where(Transaction.account_id == account_id, BALANCE_ROW)
            .subquery()
        )
        result = await self.session.execute(
            select(ledger.c.id, ledger.c.running).where(ledger.c.id.in_(txn_ids))
        )
        return {row_id: Decimal(str(total)) for row_id, total in result.all()}

    async def sum_by_category_by_month(
        self,
        category_id: uuid.UUID,
        end_date: date,
    ) -> dict[date, Decimal]:
        """Return {month_start: total_amount} for all months up to end_date.

        Category activity sums LEAF rows (plain transactions + split children;
        split parents carry no category) and only POSTED amounts.

        ON_BUDGET_ACCOUNT keeps the category term over the same accounts as
        the balance term it is subtracted from: a categorized row on a
        tracking account moved envelopes (and, via the floor, Ready to
        Assign) while its account contributed nothing to any balance. Every
        legitimately categorized row is on-budget already — the transfer rule
        guarantees it — so this is a no-op on correct data and a repair on a
        stray row.

        Those four clauses are `CLASS_TOTAL_ROW`, read by name so the
        envelope's activity and the savings figure's cut
        (`sum_categories_dated_after`) are one row set.

        The one-category form of `sum_all_categories_by_month`, and it is that
        query: the two were written out separately, which is how the history
        strategies came to run one of them per envelope.
        """
        by_category = await self.sum_all_categories_by_month([category_id], end_date=end_date)
        return by_category.get(category_id, {})

    async def late_arrivals(self, budget_id: uuid.UUID) -> list[Transaction]:
        """The budget's live late arrivals (`txn_filters.LATE_ARRIVAL`), oldest
        first — the rows its import month lists as having arrived from before
        the budget started.

        LEAF rows, like every envelope sum: a split's legs are what carry
        categories, and a parent would list the same money twice. Every
        on-budget account, not only categorized rows — an unfiled straggler
        is exactly the one the person needs to see. Loaded with the computed
        fields, so `payee_of_record_id` names a leg's payee.
        """
        result = await self.session.execute(
            self.with_computed(
                select(Transaction)
                .where(
                    Transaction.budget_id == budget_id,
                    NOT_DELETED,
                    LEAF,
                    ON_BUDGET_ACCOUNT,
                    LATE_ARRIVAL,
                )
                .order_by(Transaction.date, Transaction.id)
            )
        )
        return list(result.scalars().all())

    async def count_by_category(self, category_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
        """Live rows filed in each category: {category: count}.

        One grouped query rather than a count per category. The archived
        listing shows a count per row, and a loop there would be the same 3N+1
        the accounts listing was just cured of.

        Categories with no rows are absent from the result — the caller reads
        it with a zero default, since a missing key would otherwise render as
        "unknown" where the answer is none.
        """
        if not category_ids:
            return {}
        result = await self.session.execute(
            select(Transaction.category_id, func.count().label("n"))
            .where(Transaction.category_id.in_(category_ids), NOT_DELETED)
            .group_by(Transaction.category_id)
        )
        return {row["category_id"]: int(row["n"]) for row in result.mappings()}

    async def count_for_account(self, account_id: uuid.UUID) -> int:
        """Live rows on the account — zero means the register is empty."""
        result = await self.session.execute(
            select(func.count()).where(
                Transaction.account_id == account_id,
                NOT_DELETED,
            )
        )
        return result.scalar_one()

    async def sum_by_account_by_month(
        self,
        account_id: uuid.UUID,
        end_date: date,
    ) -> dict[date, Decimal]:
        """Return {month_start: net balance change} for all months up to end_date.

        Account-balance semantics: PARENT_ROW rows only (a split parent's
        amount equals its children's sum) and POSTED amounts. A month's total
        is exactly how much the account balance moved during that month.
        """
        result = await self.session.execute(
            select(
                TXN_YEAR.label("yr"),
                TXN_MONTH.label("mo"),
                func.coalesce(func.sum(Transaction.amount), 0).label("total"),
            )
            .where(
                Transaction.account_id == account_id,
                NOT_DELETED,
                PARENT_ROW,
                POSTED,
                Transaction.date <= end_date,
            )
            .group_by(TXN_YEAR, TXN_MONTH)
        )
        return {month_of(row): row["total"] for row in result.mappings()}

    async def _sum_account_rows_by_month(
        self, account_id: uuid.UUID, end_date: date, *predicates
    ) -> dict[date, Decimal]:
        result = await self.session.execute(
            select(
                TXN_YEAR.label("yr"),
                TXN_MONTH.label("mo"),
                func.coalesce(func.sum(Transaction.amount), 0).label("total"),
            )
            .where(Transaction.account_id == account_id, Transaction.date <= end_date, *predicates)
            .group_by(TXN_YEAR, TXN_MONTH)
        )
        return {month_of(row): row["total"] for row in result.mappings()}

    async def sum_loan_payments_by_month(
        self, account_id: uuid.UUID, end_date: date
    ) -> dict[date, Decimal]:
        """{month_start: money that arrived from another account} on a debt's
        ledger — its payments. See LOAN_PAYMENT_ROW for why net movement is
        the wrong reading."""
        return await self._sum_account_rows_by_month(account_id, end_date, LOAN_PAYMENT_ROW)

    async def sum_debt_interest_by_month(
        self, account_id: uuid.UUID, end_date: date
    ) -> dict[date, Decimal]:
        """{month_start: interest and fees charged (negative)} on a debt's
        ledger — the plain outflows YNAB and a hand-kept register put there."""
        return await self._sum_account_rows_by_month(account_id, end_date, DEBT_INTEREST_ROW)

    async def owed_at_month_open(self, account_id: uuid.UUID, month: date) -> Decimal:
        """What a debt's ledger said was owed as `month` opened — last
        month's close, the balance a lender charges the month's interest on
        (`opening_position`).

        Positive is owed, the liability page's sign. Not clamped: a ledger in
        credit at the open answers negative, and `interest_for_month` is the
        one place that decides what that costs (nothing).
        """
        result = await self.session.execute(
            select(func.coalesce(func.sum(Transaction.amount), 0)).where(
                Transaction.account_id == account_id, opening_position(month)
            )
        )
        # Subtracted from zero, not negated: an empty ledger reads 0, not -0.
        return Decimal("0") - Decimal(result.scalar_one())

    async def sum_plain_deposits_by_month(
        self, account_id: uuid.UUID, end_date: date
    ) -> dict[date, Decimal]:
        """{month_start: positive rows with no partner account} on a debt's
        ledger — balance adjustments, or payments typed without a transfer,
        which the payment reading leaves out and the page should mention."""
        return await self._sum_account_rows_by_month(account_id, end_date, PLAIN_DEPOSIT_ROW)

    async def sum_category_outflows_by_month(
        self,
        category_id: uuid.UUID,
        end_date: date,
    ) -> dict[date, Decimal]:
        """Return {month_start: outflow total (negative)} through end_date.

        Only spending rows (amount < 0): used to read a debt-linked
        category's outflows as debt payments — an unrelated refund landing
        in the category must not be mistaken for a reversed payment.
        """
        result = await self.session.execute(
            select(
                TXN_YEAR.label("yr"),
                TXN_MONTH.label("mo"),
                func.coalesce(func.sum(Transaction.amount), 0).label("total"),
            )
            .where(
                Transaction.category_id == category_id,
                NOT_DELETED,
                LEAF,
                POSTED,
                CASH_FLOW_ROW,
                Transaction.amount < 0,
                Transaction.date <= end_date,
            )
            .group_by(TXN_YEAR, TXN_MONTH)
        )
        return {month_of(row): row["total"] for row in result.mappings()}

    async def sum_all_categories_by_month(
        self,
        category_ids: list[uuid.UUID],
        end_date: date | None = None,
    ) -> dict[uuid.UUID, dict[date, Decimal]]:
        """Batch return {category_id: {month_start: total_amount}} through end_date.

        end_date=None returns all months, including future-dated activity —
        the snapshot rebuild needs the full timeline.

        `CLASS_TOTAL_ROW` for the same reason as `sum_by_category_by_month`:
        the two read one predicate, and it spans the same accounts as the
        balance term.
        """
        if not category_ids:
            return {}
        where = [Transaction.category_id.in_(category_ids), CLASS_TOTAL_ROW]
        if end_date is not None:
            where.append(Transaction.date <= end_date)
        rows = by_budget_month(Transaction.category_id, Transaction.amount, where=where)
        result = await self.session.execute(
            select(
                rows.c.category_id, rows.c.month, func.sum(rows.c.amount).label("total")
            ).group_by(rows.c.category_id, rows.c.month)
        )
        out: dict[uuid.UUID, dict[date, Decimal]] = {}
        for row in result.mappings():
            out.setdefault(row["category_id"], {})[row["month"]] = row["total"]
        return out

    async def sum_categories_dated_after(
        self,
        budget_id: uuid.UUID,
        category_ids: Sequence[uuid.UUID],
        after: date,
        through: date,
    ) -> dict[uuid.UUID, Decimal]:
        """{category: signed total of its rows dated in (after, through]}.

        The part of a month's envelope activity that has not happened yet on
        `after` — what `domain.savings.balance_at` takes off the page's
        Available to read a mid-month balance. Over `CLASS_TOTAL_ROW`, the
        rows the page's own activity sums (`sum_all_categories_by_month`), so
        the cut removes exactly rows the Available holds. Categories with no
        such rows are absent.

        And only rows in `after`'s own `BUDGET_MONTH`, for the same reason: a
        late arrival dated in the anchor month counts in the month after it,
        so the anchor month's Available never held it and its cut must not
        take it off.
        """
        if not category_ids or through <= after:
            return {}
        result = await self.session.execute(
            select(Transaction.category_id, func.sum(Transaction.amount).label("total"))
            .where(
                Transaction.budget_id == budget_id,
                Transaction.category_id.in_(list(category_ids)),
                CLASS_TOTAL_ROW,
                Transaction.date > after,
                Transaction.date <= through,
                BUDGET_MONTH == month_start(after),
            )
            .group_by(Transaction.category_id)
        )
        return {row["category_id"]: Decimal(str(row["total"])) for row in result.mappings()}

    async def count_categories_between(
        self, budget_id: uuid.UUID, category_ids: Sequence[uuid.UUID], start: date, end: date
    ) -> dict[uuid.UUID, int]:
        """{category: its `CLASS_TOTAL_ROW` rows dated in [start, end]} — the
        row count a savings contributor for a kept-here envelope carries."""
        if not category_ids:
            return {}
        result = await self.session.execute(
            select(Transaction.category_id, func.count().label("n"))
            .where(
                Transaction.budget_id == budget_id,
                Transaction.category_id.in_(list(category_ids)),
                CLASS_TOTAL_ROW,
                Transaction.date >= start,
                Transaction.date <= end,
            )
            .group_by(Transaction.category_id)
        )
        return {row["category_id"]: int(row["n"]) for row in result.mappings()}

    async def sum_credit_outflows_by_category(
        self,
        budget_id: uuid.UUID,
        end_date: date,
    ) -> dict[uuid.UUID, dict[uuid.UUID, dict[date, Decimal]]]:
        """Net categorized card spending: {category: {card: {month: SIGNED net}}}.

        The funding-source input of domain/cards.py: how much of each
        category's month was spent on each card. NET per month and signed —
        refunds subtract, and a month that nets to a refund arrives
        NEGATIVE, never clamped: the release it carries belongs to a
        reservation made in an earlier month, and `card_funding`'s running
        walk is what decides how much of it releases. (Clamping here is how
        every cross-month refund got discarded and the set-asides ratcheted
        upward — "The Unreleased Reservation".) Same row predicates as
        `sum_all_categories_by_month`, narrowed to card accounts, so the split
        can never claim more credit spending than the activity sum counted.

        The rows are `txn_filters.CARD_RESERVING_ROW` — a spendable
        envelope's (`category_filters.SPENDABLE`) live, posted leaf on a card
        — the predicate the transaction listing serves as
        `card_reserving=true`, so the rows a card's "what set this aside"
        lists are the rows summed here. Whatever is not one and is not a
        payment from cash is an unbudgeted card credit, by construction — see
        `sum_unclaimed_card_rows`.
        """
        rows = by_budget_month(
            Transaction.category_id,
            Transaction.account_id,
            Transaction.amount,
            where=(
                Transaction.budget_id == budget_id,
                CARD_RESERVING_ROW,
                Transaction.date <= end_date,
            ),
        )
        result = await self.session.execute(
            select(
                rows.c.category_id,
                rows.c.account_id,
                rows.c.month,
                func.sum(-rows.c.amount).label("outflow"),
            ).group_by(rows.c.category_id, rows.c.account_id, rows.c.month)
        )
        out: dict[uuid.UUID, dict[uuid.UUID, dict[date, Decimal]]] = {}
        for row in result.mappings():
            net = Decimal(str(row["outflow"]))
            if net == 0:
                continue
            out.setdefault(row["category_id"], {}).setdefault(row["account_id"], {})[
                row["month"]
            ] = net
        return out

    async def sum_card_payments_by_month(
        self,
        budget_id: uuid.UUID,
        end_date: date,
    ) -> dict[uuid.UUID, dict[date, Decimal]]:
        """Money that arrived on each card from the budget's cash:
        {card: {month: amount ≥ 0}} — the outflow side of the card's
        card's envelope.

        A payment is an inflow transfer leg on the card whose counterpart is
        a cash account. A direct deposit typed onto the card (a partner
        paying the card company themselves, a balance adjustment) reduces
        what is owed but drew on nobody's set-aside, so it is not counted —
        and a card→card balance transfer moves debt, not reserved cash, so
        the cash-counterpart test excludes it too. Both of those land in
        `sum_unclaimed_card_rows` instead, which selects on the negation
        of the very same expression.
        """
        rows = by_budget_month(
            Transaction.account_id,
            Transaction.amount,
            where=(
                Transaction.budget_id == budget_id,
                NOT_DELETED,
                PARENT_ROW,
                POSTED,
                ON_CARD_ACCOUNT,
                CARD_PAYMENT_FROM_CASH,
                Transaction.date <= end_date,
            ),
        )
        result = await self.session.execute(
            select(rows.c.account_id, rows.c.month, func.sum(rows.c.amount).label("paid")).group_by(
                rows.c.account_id, rows.c.month
            )
        )
        out: dict[uuid.UUID, dict[date, Decimal]] = {}
        for row in result.mappings():
            out.setdefault(row["account_id"], {})[row["month"]] = Decimal(str(row["paid"]))
        return out

    async def card_payment_dates(
        self,
        budget_id: uuid.UUID,
        account_id: uuid.UUID,
        since: date,
        on_or_before: date,
    ) -> list[date]:
        """The date of every payment onto one card in [since, on_or_before],
        oldest first, one entry per leg — two payments on one day are two
        entries.

        A payment is what `sum_card_payments_by_month` sums — the same
        `CARD_PAYMENT_FROM_CASH` leg on an on-budget card — so a refund, a
        card→card transfer and money from an off-budget account are not
        payments here either. The card-due reminder (frontend
        `utils/paymentDue.ts`) matches each one to at most one bill, which is
        why it needs every date and not just the latest: a late payment for
        October must not also pay November.

        Deliberately NOT `POSTED`: that term keeps pending rows out of money
        AGGREGATES, and these are dates, not a sum. A payment the bank still
        shows as pending has been made; making the household wait for it to
        post before the reminder lets go would ask them to dismiss a bill
        they have paid. If the bank drops the row, the reminder comes back.

        `on_or_before` is the person's today: a payment scheduled ahead is
        not one that has landed.
        """
        result = await self.session.execute(
            select(Transaction.date)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.account_id == account_id,
                NOT_DELETED,
                PARENT_ROW,
                ON_CARD_ACCOUNT,
                CARD_PAYMENT_FROM_CASH,
                Transaction.date >= since,
                Transaction.date <= on_or_before,
            )
            .order_by(Transaction.date)
        )
        return list(result.scalars().all())

    async def sum_unclaimed_card_rows(
        self,
        budget_id: uuid.UUID,
        end_date: date,
    ) -> dict[uuid.UUID, dict[date, Decimal]]:
        """Card rows the budget has no claim on: {card: {month: signed net}}.

        Neither a payment from the budget's cash (`sum_card_payments_by_month`)
        nor a category's own money coming back
        (`sum_credit_outflows_by_category`) — a partner paying the card
        themselves, a promotional credit, a bank adjustment, and in the other
        direction a charge that arrived from sync and has not been filed yet,
        or a cash advance. It moves what is owed and touches no envelope, which
        is correct.

        It exists because the card reserve identity has to *name* it. Without
        this term the only honest form of `set_aside + uncovered == -balance`
        was one qualified into uselessness — "for a card with no assignments
        and no inflows that predate their reservations" — and those were
        precisely the histories that broke it.

        **The sum is a signed net, and that is load-bearing.** This was
        `sum_unbudgeted_card_credits` and claimed only `amount > 0`, so an
        unfiled charge reached no term — and a bound whose left side moves by
        the net while its allowance moves by the positive half passes by
        exactly the amount it fails to count. See `UNCLAIMED_CARD_ROW`.

        `txn_filters.UNCLAIMED_CARD_ROW` is the complement of the other two
        sums *written as one*: it negates `category_filters.SPENDABLE`, the
        same expression that picks the ids passed to
        `sum_credit_outflows_by_category`, and `CARD_PAYMENT_FROM_CASH`, the
        same expression `sum_card_payments_by_month` selects on. Spelled out
        independently it said `category_id IS NULL`, which excludes a row filed
        to a category that exists but cannot release — income, a card's own
        envelope — so such a row reached no term at all.
        """
        rows = by_budget_month(
            Transaction.account_id,
            Transaction.amount,
            where=(
                Transaction.budget_id == budget_id,
                UNCLAIMED_CARD_ROW,
                Transaction.date <= end_date,
            ),
        )
        result = await self.session.execute(
            select(
                rows.c.account_id, rows.c.month, func.sum(rows.c.amount).label("unclaimed")
            ).group_by(rows.c.account_id, rows.c.month)
        )
        out: dict[uuid.UUID, dict[date, Decimal]] = {}
        for row in result.mappings():
            out.setdefault(row["account_id"], {})[row["month"]] = Decimal(str(row["unclaimed"]))
        return out

    _BULK_CHUNK = 1000  # ~15k params/chunk, well under asyncpg's 32767 limit

    async def bulk_create(self, transactions: Sequence[Mapping[str, Any]]) -> int:
        """Bulk insert transactions in chunks. Returns count inserted.

        Each chunk is its own INSERT statement, and Postgres validates the
        transfer_id self-FK at end of statement — rows must not reference ids
        in a LATER chunk. Callers linking rows to each other (the YNAB
        importer) insert with transfer_id NULL and link afterwards via
        bulk_link_transfers."""
        if not transactions:
            return 0
        for i in range(0, len(transactions), self._BULK_CHUNK):
            chunk = transactions[i : i + self._BULK_CHUNK]
            await self.session.execute(insert(Transaction).values(chunk))
        await self.session.flush()
        return len(transactions)

    async def list_unpaired_transfer_legs(self, budget_id: uuid.UUID) -> list[Transaction]:
        """Every leg the hygiene panel counts, oldest first.

        Same predicate as the count and the `is:unpaired` filter — the number,
        the list and the repair pass must be looking at one rule.
        """
        q = (
            self.with_computed(select(Transaction))
            .where(
                Transaction.budget_id == budget_id,
                NOT_DELETED,
                Transaction.parent_transaction_id.is_(None),
                Transaction.is_split == False,  # noqa: E712
                UNPAIRED_TRANSFER_LEG,
            )
            .order_by(Transaction.date, Transaction.created_at)
        )
        return list((await self.session.execute(q)).scalars().all())

    async def list_categorized_tracking_rows(self, budget_id: uuid.UUID) -> list[Transaction]:
        """Leaf rows on off-budget accounts that carry a category — every one
        a rule violation (domain/transfers.py: a category may sit only on an
        on-budget row). The activity sums exclude them, so they move no money;
        they are listed for the hygiene repair that strips them. Same
        predicate as the hygiene count, one rule for both."""
        q = (
            self.with_computed(select(Transaction))
            .where(
                Transaction.budget_id == budget_id,
                NOT_DELETED,
                LEAF,
                Transaction.category_id.isnot(None),
                ~ON_BUDGET_ACCOUNT,
            )
            .order_by(Transaction.date, Transaction.created_at, Transaction.id)
        )
        return list((await self.session.execute(q)).scalars().all())

    async def find_transfer_candidates(
        self,
        *,
        account_id: uuid.UUID,
        amount: Decimal,
        counterpart_account_id: uuid.UUID | None = None,
        on_date: date | None = None,
        date_tolerance_days: int = 0,
    ) -> list[Transaction]:
        """Rows in `account_id` that could be the missing side of a transfer.

        Always: live, unlinked, not part of a split, exactly `amount`.
        `counterpart_account_id` narrows to legs whose transfer payee points
        back at that account — the high-confidence shape auto-linking trusts.
        Left None, plain rows qualify too (a bank-imported far leg whose payee
        is "Online Transfer"), which is what the picker wants to offer.
        Dates: exact `on_date`, widened by `date_tolerance_days` either side.
        """
        q = self.with_computed(select(Transaction)).where(
            Transaction.account_id == account_id,
            PAIRABLE_LEG,
            Transaction.amount == amount,
        )
        if counterpart_account_id is not None:
            q = q.join(Payee, Transaction.payee_id == Payee.id).where(
                Payee.transfer_account_id == counterpart_account_id
            )
        if on_date is not None:
            if date_tolerance_days:
                q = q.where(
                    Transaction.date.between(
                        on_date - timedelta(days=date_tolerance_days),
                        on_date + timedelta(days=date_tolerance_days),
                    )
                )
            else:
                q = q.where(Transaction.date == on_date)
        q = q.order_by(Transaction.date, Transaction.created_at)
        return list((await self.session.execute(q)).scalars().all())

    async def list_pairable_legs(
        self, budget_id: uuid.UUID, *, since: date, until: date
    ) -> list[Transaction]:
        """Every unlinked, whole, live row in the budget between two dates.

        The raw material for `domain/transfers.pair_legs`, which decides which
        of them are two sides of one movement. Deliberately budget-wide and
        account-agnostic: `find_transfer_candidates` answers "given this row
        and this target account", which is the picker's question and needs a
        human to have named the account first. Nothing asked this one, which is
        why two synced legs of one payment never met.

        Bounded by date rather than by sync run: the far leg is routinely older
        than the rows that just arrived (a bank posts the two sides days
        apart), so a run-scoped query would miss exactly the pairs worth
        finding.
        """
        q = (
            select(Transaction)
            .where(
                Transaction.budget_id == budget_id,
                PAIRABLE_LEG,
                Transaction.date.between(since, until),
            )
            .order_by(Transaction.date, Transaction.created_at)
        )
        return list((await self.session.execute(q)).scalars().all())

    async def bulk_link_transfers(self, links: list[tuple[uuid.UUID, uuid.UUID]]) -> None:
        """Set transfer_id on already-inserted rows: (row_id, partner_id) pairs.

        Exists because a linked pair straddling a bulk_create chunk boundary
        used to violate the self-FK — the first chunk's statement referenced a
        partner row the next chunk hadn't inserted yet."""
        if not links:
            return
        for i in range(0, len(links), self._BULK_CHUNK):
            chunk = links[i : i + self._BULK_CHUNK]
            await self.session.execute(
                update(Transaction),
                [{"id": row_id, "transfer_id": partner_id} for row_id, partner_id in chunk],
            )
        await self.session.flush()

    async def find_by_sync_id(self, account_id: uuid.UUID, sync_id: str) -> Transaction | None:
        """Find a transaction by bank sync ID (SimpleFIN, Plaid, etc.)."""
        result = await self.session.execute(
            select(Transaction)
            .where(
                Transaction.account_id == account_id,
                Transaction.sync_id == sync_id,
                Transaction.is_deleted == False,  # noqa: E712
            )
            .order_by(Transaction.created_at.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def was_deleted_by_user(self, account_id: uuid.UUID, sync_id: str) -> bool:
        """A soft-deleted row still holding this bank id.

        A row the person deleted keeps its id; a row the sync removed itself
        (a pending hold the bank dropped) gives the id up first, and a merge
        moves the id to the survivor. So a deleted row that still carries the
        id is a person's decision, and the feed reporting the id again is not
        grounds to overrule it.
        """
        result = await self.session.execute(
            select(Transaction.id)
            .where(
                Transaction.account_id == account_id,
                Transaction.sync_id == sync_id,
                Transaction.is_deleted == True,  # noqa: E712
            )
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def oldest_open_hold(self, account_ids: list[uuid.UUID], sync_source: str) -> date | None:
        """The earliest live row still linked only to a bank hold, across
        these accounts — how far back a sync's window must reach for every
        such row to be judged (`domain.sync_window.live_window`)."""
        if not account_ids:
            return None
        result = await self.session.execute(
            select(func.min(Transaction.date)).where(
                Transaction.account_id.in_(account_ids),
                NOT_DELETED,
                linked_to_a_hold(sync_source),
            )
        )
        return result.scalar_one_or_none()

    async def _unreported(
        self, account_id: uuid.UUID, state, on_or_after, judged_from: date, reported: set[str]
    ) -> list[Transaction]:
        """Live parent rows in `state` whose bank id the account's feed did
        not carry, dated (by `on_or_after`) inside the days the feed covered.

        Both bounds are load-bearing. A row outside `judged_from` was not
        asked about; and an account whose feed carried no ids at all proves
        nothing, so with `reported` empty nothing is judged — callers skip
        such accounts before they get here, and this refuses to be the place
        that forgets.
        """
        if not reported:
            return []
        q = select(Transaction).where(
            Transaction.account_id == account_id,
            NOT_DELETED,
            PARENT_ROW,
            state,
            on_or_after >= judged_from,
            Transaction.sync_id.notin_(reported),
        )
        result = await self.session.execute(q.order_by(Transaction.date, Transaction.id))
        return list(result.scalars().all())

    async def find_stale_pending_synced(
        self, account_id: uuid.UUID, sync_source: str, judged_from: date, reported: set[str]
    ) -> list[Transaction]:
        """Sync-created pending rows whose bank id the feed no longer reports
        — the bank dropped the auth or re-identified it at posting. Never a
        user row (`sync_created_pending`)."""
        return await self._unreported(
            account_id, sync_created_pending(sync_source), Transaction.date, judged_from, reported
        )

    async def find_stale_provisional_links(
        self, account_id: uuid.UUID, sync_source: str, judged_from: date, reported: set[str]
    ) -> list[Transaction]:
        """User rows linked to a hold the feed no longer reports: the bank
        dropped the hold or re-identified it at posting. Such a row can never
        clear through its link again (`user_row_linked_to_hold`)."""
        return await self._unreported(
            account_id,
            user_row_linked_to_hold(sync_source),
            Transaction.date,
            judged_from,
            reported,
        )

    async def find_unreported_postings(
        self, account_id: uuid.UUID, sync_source: str, judged_from: date, reported: set[str]
    ) -> list[Transaction]:
        """Rows linked to a POSTED bank record whose id the feed no longer
        reports, by the bank's own date (`posted_bank_link`). Run after the
        posting loop, so a re-identified posting has already been adopted and
        carries an id the feed does report."""
        return await self._unreported(
            account_id, posted_bank_link(sync_source), BANK_DATE, judged_from, reported
        )

    async def live_sync_ids(self, account_id: uuid.UUID, sync_ids: set[str]) -> set[str]:
        """Which of these bank ids a live row on the account carries now."""
        if not sync_ids:
            return set()
        result = await self.session.execute(
            select(Transaction.sync_id).where(
                Transaction.account_id == account_id,
                NOT_DELETED,
                Transaction.sync_id.in_(sync_ids),
            )
        )
        return {sid for sid in result.scalars().all() if sid is not None}

    async def update_cleared(self, transaction_id: uuid.UUID, cleared: str) -> None:
        await self.session.execute(
            update(Transaction).where(Transaction.id == transaction_id).values(cleared=cleared)
        )
        await self.session.flush()

    async def set_children_cleared(self, parent_id: uuid.UUID, cleared: str) -> None:
        """Mirror a parent's cleared state onto its split children.

        Children must always share the parent's cleared status; any code path
        that upgrades a split parent's cleared state goes through here.
        """
        await self.session.execute(
            update(Transaction)
            .where(
                Transaction.parent_transaction_id == parent_id,
                Transaction.is_deleted == False,  # noqa: E712
            )
            .values(cleared=cleared)
        )
        await self.session.flush()

    # ─── Essentials: one query, three readers ──────────────────────────────

    async def _necessity_scope(
        self,
        budget_id: uuid.UUID,
        tier: NecessityTier,
        bound_categories: Sequence[uuid.UUID] | None,
    ) -> tuple[list, str]:
        """How this tier's membership is decided for this budget, and by which
        rule.

        Precedence: categories the user bound in the Guide ("bound"); else the
        tier's own tags, when any is applied ("tag"); else all spending ("all")
        — the Guide's original fallback, which the reports treat as "nothing
        tagged yet" rather than show a figure that equals burn rate.

        **The applied-count asks about the same tags the predicate uses.** It
        used to count `payee_tags` as well, while `ESSENTIAL_TAGGED` has been
        categories-only since the payee arm was retired — so a household that
        tagged only a payee got basis "tag", the burn-rate warning suppressed,
        and a cost of living of 0.00. The Essentials empty state was still
        telling people to tag a payee at the time.
        """
        if bound_categories:
            return [Transaction.category_id.in_(list(bound_categories))], "bound"
        # `TIER_TAG_KEYS` and `tagged_category_ids` are what `tier_scope`
        # builds its tag arm from, so the count and the predicate cannot ask
        # about different tags.
        applied = (
            select(func.count())
            .select_from(Category)
            .where(
                Category.budget_id == budget_id,
                Category.id.in_(tagged_category_ids(*TIER_TAG_KEYS[tier])),
            )
            .scalar_subquery()
        )
        if (await self.session.execute(select(applied))).scalar_one() > 0:
            return [tier_scope(tier)], "tag"
        return [], "all"

    @staticmethod
    def _necessity_rows_where(budget_id: uuid.UUID, since: date, until: date, scope: list) -> list:
        """Which rows this family looks at, before class is considered.

        Split from the class filter so "counted" and "left out and explained"
        are built from one statement of the scope and two complementary class
        terms. Written twice, they would drift into explaining an absence that
        was never in scope to begin with.
        """
        return [
            Transaction.budget_id == budget_id,
            NOT_DELETED,
            POSTED,
            LEAF,
            ON_BUDGET_ACCOUNT,
            Transaction.date >= since,
            Transaction.date <= until,
            *scope,
        ]

    @classmethod
    def _necessity_where(cls, budget_id: uuid.UUID, since: date, until: date, scope: list) -> list:
        return [
            *cls._necessity_rows_where(budget_id, since, until, scope),
            ACTIVITY_CLASS.in_(COST_OF_LIVING_CLASSES),
        ]

    async def essential_spend(
        self,
        budget_id: uuid.UUID,
        since: date,
        until: date,
        bound_categories: Sequence[uuid.UUID] | None = None,
        tier: NecessityTier = NecessityTier.ESSENTIAL,
    ) -> tuple[Decimal, str]:
        """Signed sum of essential spending in the window (outflows are
        negative), and the rule that scoped it — see `_necessity_scope`."""
        scope, basis = await self._necessity_scope(budget_id, tier, bound_categories)
        total = (
            await self.session.execute(
                apply_class_joins(
                    select(func.coalesce(func.sum(Transaction.amount), 0))
                    .select_from(Transaction)
                    .where(*self._necessity_where(budget_id, since, until, scope))
                )
            )
        ).scalar_one()
        return Decimal(total), basis

    async def essential_tagged_categories(self, budget_id: uuid.UUID) -> list:
        """(id, name, group_name, sinking) for every category tagged Essential
        that is still on the budget; `sinking` is whether it is also a
        Long-term expense (`IS_SINKING_FUND`).

        The reports built on `essential_spend_by_category_month` are built from
        TRANSACTION rows, so a tagged category that has not been spent in the
        window produces no row and vanishes from the list entirely. Sorted by
        total, the survivors look exactly like a top-N — "I tagged 8 and the
        report shows 5, and the total only adds up those 5". It was adding up
        all of them; three of them were nothing.

        A category with no spending is a real answer to "what does a lean month
        cost": it costs nothing this window, which is different from not being
        essential, and different again from being missing. So the list is
        seeded from here and the rows fill it in.

        `NOT_ARCHIVED_ANYWHERE` rather than `Category.is_archived`: a live
        category inside an archived group is off the budget too, and it is the
        half that gets forgotten.

        The lean tier only, and by tag only. There is no Cost of Living
        variant: that tier also admits debt principal BY CLASS, per row, which
        no list of tagged categories can say — a tier-seeded list built from
        tags alone would omit the untagged car payment the tier's figures
        count. If one is ever needed, derive it from `tier_scope`.
        """
        tagged = tagged_category_ids(*TIER_TAG_KEYS[NecessityTier.ESSENTIAL])
        q = (
            select(
                Category.id,
                Category.name,
                CategoryGroup.name.label("group_name"),
                # Also a Long-term expense: what the spread setting spreads.
                IS_SINKING_FUND.label("sinking"),
            )
            .select_from(Category)
            .outerjoin(CategoryGroup, CategoryGroup.id == Category.category_group_id)
            .where(
                Category.budget_id == budget_id,
                Category.id.in_(tagged),
                LIVE_CATEGORY,
                NOT_ARCHIVED_ANYWHERE,
            )
            .order_by(Category.name)
        )
        return list((await self.session.execute(q)).all())

    async def essential_spend_by_category_month(
        self,
        budget_id: uuid.UUID,
        since: date,
        until: date,
        bound_categories: Sequence[uuid.UUID] | None = None,
        tier: NecessityTier = NecessityTier.ESSENTIAL,
    ) -> tuple[list, str]:
        """(category_id, category_name, group_id, group_name, month, total, sinking) rows
        over the same predicate as `essential_spend`, grouped by calendar
        month. A payee-tagged row without a category groups under None.

        `sinking` is `IN_SINKING_FUND`, a property of the row's category, so
        grouping by it never splits a category's month: it lets the coverage
        series spread sinking-fund bills without a second query."""
        scope, basis = await self._necessity_scope(budget_id, tier, bound_categories)
        month = func.date_trunc(literal_column("'month'"), Transaction.date).label("month")
        sinking = IN_SINKING_FUND.label("sinking")
        q = (
            select(
                Transaction.category_id,
                Category.name.label("category_name"),
                CategoryGroup.id.label("group_id"),
                CategoryGroup.name.label("group_name"),
                month,
                func.sum(Transaction.amount).label("total"),
                sinking,
            )
            .select_from(Transaction)
            .outerjoin(Category, Category.id == Transaction.category_id)
            .outerjoin(CategoryGroup, CategoryGroup.id == Category.category_group_id)
            .where(*self._necessity_where(budget_id, since, until, scope))
            .group_by(
                Transaction.category_id,
                Category.name,
                CategoryGroup.id,
                CategoryGroup.name,
                month,
                sinking,
            )
        )
        rows = (await self.session.execute(apply_class_joins(q))).all()
        return list(rows), basis

    async def essential_excluded_by_class(
        self,
        budget_id: uuid.UUID,
        since: date,
        until: date,
        bound_categories: Sequence[uuid.UUID] | None = None,
        tier: NecessityTier = NecessityTier.ESSENTIAL,
    ) -> tuple[list, str]:
        """(category_id, cls, amount) for rows this family scopes IN but does
        not count — same window, same scope, complementary class filter.

        The reports built on `_ESSENTIAL_CLASSES` are the ones people point at
        a category and expect to see. When one is missing, absence is the only
        signal, and absence reads as a bug — "I tagged ten and two showed up".
        This is what lets those reports name what they left out and why,
        instead of leaving the reader to guess.

        The complement of `_ESSENTIAL_CLASSES`, not a hand-listed set: a class
        added there must leave here on the same day, or a row could be counted
        and explained-as-missing at once.
        """
        scope, basis = await self._necessity_scope(budget_id, tier, bound_categories)
        q = (
            select(
                Transaction.category_id.label("id"),
                ACTIVITY_CLASS.label("cls"),
                func.sum(Transaction.amount).label("amount"),
            )
            .select_from(Transaction)
            .where(
                *self._necessity_rows_where(budget_id, since, until, scope),
                ACTIVITY_CLASS.notin_(COST_OF_LIVING_CLASSES),
            )
            .group_by(Transaction.category_id, ACTIVITY_CLASS)
        )
        rows = (await self.session.execute(apply_class_joins(q))).all()
        return list(rows), basis

    async def discretionary_by_category_month(
        self, budget_id: uuid.UUID, since: date, until: date
    ) -> tuple[list, str]:
        """(category_id, category_name, group_id, group_name, month, total)
        rows of discretionary spending (`DISCRETIONARY_ROW`) in the window,
        grouped by calendar month, and the basis the wide tier was decided on.

        Uncategorized rows carry a null category and group: real spending,
        and the bucket the report names rather than drops.

        **No rows at all on basis "all".** With nothing tagged Essential or
        Cost of living, "outside Cost of living" is every SPENDING row — the
        whole burn rate, wearing a name that says it was chosen. The basis is
        the wide tier's own (`_necessity_scope`), so this report and Cost of
        Living agree about whether the household has chosen anything, and the
        rows are not read when it has not: a figure that must not be shown is
        safest never computed.
        """
        _, basis = await self._necessity_scope(budget_id, NecessityTier.COST_OF_LIVING, None)
        if not basis_is_chosen(basis):
            return [], basis
        month = func.date_trunc(literal_column("'month'"), Transaction.date).label("month")
        q = (
            select(
                Transaction.category_id,
                Category.name.label("category_name"),
                CategoryGroup.id.label("group_id"),
                CategoryGroup.name.label("group_name"),
                month,
                func.sum(Transaction.amount).label("total"),
            )
            .select_from(Transaction)
            .outerjoin(Category, Category.id == Transaction.category_id)
            .outerjoin(CategoryGroup, CategoryGroup.id == Category.category_group_id)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.date >= since,
                Transaction.date <= until,
                DISCRETIONARY_ROW,
            )
            .group_by(
                Transaction.category_id, Category.name, CategoryGroup.id, CategoryGroup.name, month
            )
        )
        rows = (await self.session.execute(apply_class_joins(q))).all()
        return list(rows), basis

    async def dispensable_rows(self, budget_id: uuid.UUID, since: date, until: date) -> list:
        """Every dispensable row (`DISPENSABLE_ROW`) dated in [since, until]:
        (basket_id, category_id, category_name, group_name, payee_id,
        payee_name, date, amount), oldest first.

        Rows, not totals: the report reads three windows (this one, the one
        before, twelve months of bars) and a purchase's size, and
        `domain.dispensable` does all of that from one read. A split leg is
        named by its basket's payee (`PAYEE_OF_RECORD`) and carries its
        basket's id — the parent's, so a split's legs are one purchase."""
        q = (
            select(
                PURCHASE_ID.label("basket_id"),
                Transaction.category_id,
                Category.name.label("category_name"),
                CategoryGroup.name.label("group_name"),
                PAYEE_OF_RECORD.label("payee_id"),
                Payee.name.label("payee_name"),
                Transaction.date,
                Transaction.amount,
            )
            .select_from(Transaction)
            .join(Category, Category.id == Transaction.category_id)
            .join(CategoryGroup, CategoryGroup.id == Category.category_group_id)
        )
        q = (
            join_split_parent(q)
            .outerjoin(Payee, Payee.id == PAYEE_OF_RECORD)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.date >= since,
                Transaction.date <= until,
                DISPENSABLE_ROW,
            )
            .order_by(Transaction.date, Transaction.id)
        )
        return list((await self.session.execute(apply_class_joins(q))).all())

    async def count_tagged_categories(self, budget_id: uuid.UUID, *system_keys: str) -> int:
        """How many live categories carry any of these system tags."""
        q = (
            select(func.count())
            .select_from(Category)
            .where(
                Category.budget_id == budget_id,
                LIVE_CATEGORY,
                Category.id.in_(tagged_category_ids(*system_keys)),
            )
        )
        return (await self.session.execute(q)).scalar_one()

    async def necessity_basis(self, budget_id: uuid.UUID, tier: NecessityTier) -> str:
        """How this tier's membership is decided for this budget, by the tags
        alone (`_necessity_scope` with nothing bound): "tag" once any category
        carries the tier's tag, else "all" — nothing chosen yet."""
        _, basis = await self._necessity_scope(budget_id, tier, None)
        return basis

    async def income_split_by_category(
        self, budget_id: uuid.UUID, since: date, until: date
    ) -> list:
        """Income Split's rows over [since, until], one per category per
        bucket: (bucket, category_id, category_name, group_name, is_debt,
        sinking, liability_id, counterpart_name, total, count).

        Every row lands in one bucket, by the first of these it meets —
        ESSENTIAL_ROW ("needs"), COMMITTED_ROW, DISCRETIONARY_ROW with no
        category ("uncategorized"), DISCRETIONARY_ROW ("chosen"),
        NON_ESSENTIAL_DEBT_OUTFLOW ("debt") — and a row none of them claims
        (income, savings, a transfer between budget accounts) is not here at
        all: saved and income are the Savings Rate's own figures. The order
        only matters where predicates could overlap, and they are written not
        to; the tests hold each bucket to the report it must agree with.

        A debt payment carries the liability it pays — the category's linked
        debt, else the tracked account it went to — and that account's name,
        which is what names a payment with no category.

        Row-level first, then grouped: the liability and the account's name are
        correlated lookups, which a GROUP BY cannot take directly.
        """
        is_debt = ACTIVITY_CLASS == ActivityClass.DEBT_PRINCIPAL.value
        bucket = case(
            (ESSENTIAL_ROW, literal("needs")),
            (COMMITTED_ROW, literal("committed")),
            (and_(DISCRETIONARY_ROW, Transaction.category_id.is_(None)), literal("uncategorized")),
            (DISCRETIONARY_ROW, literal("chosen")),
            (NON_ESSENTIAL_DEBT_OUTFLOW, literal("debt")),
        )
        paid_to = (
            select(Liability.id)
            .where(Liability.linked_account_id == COUNTERPART_ACCOUNT_ID)
            .correlate(Transaction)
            .limit(1)
            .scalar_subquery()
        )
        paid_to_name = (
            select(Account.name)
            .where(Account.id == COUNTERPART_ACCOUNT_ID)
            .correlate(Transaction)
            .scalar_subquery()
        )
        rows = apply_class_joins(
            select(
                bucket.label("bucket"),
                Transaction.category_id.label("category_id"),
                Category.name.label("category_name"),
                CategoryGroup.name.label("group_name"),
                is_debt.label("is_debt"),
                IN_SINKING_FUND.label("sinking"),
                case(
                    (is_debt, func.coalesce(Category.linked_liability_id, paid_to)),
                ).label("liability_id"),
                case((is_debt, paid_to_name)).label("counterpart_name"),
                Transaction.amount.label("amount"),
                Transaction.id.label("id"),
            )
            .select_from(Transaction)
            .outerjoin(Category, Category.id == Transaction.category_id)
            .outerjoin(CategoryGroup, CategoryGroup.id == Category.category_group_id)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.date >= since,
                Transaction.date <= until,
                or_(ESSENTIAL_ROW, COMMITTED_ROW, DISCRETIONARY_ROW, NON_ESSENTIAL_DEBT_OUTFLOW),
            )
        ).subquery()
        keys = (
            rows.c.bucket,
            rows.c.category_id,
            rows.c.category_name,
            rows.c.group_name,
            rows.c.is_debt,
            rows.c.sinking,
            rows.c.liability_id,
            rows.c.counterpart_name,
        )
        q = (
            select(
                *keys,
                func.sum(rows.c.amount).label("total"),
                func.count(rows.c.id).label("count"),
            )
            .group_by(*keys)
            .order_by(rows.c.bucket, rows.c.category_name)
        )
        return list((await self.session.execute(q)).all())

    async def spending_by_month(self, budget_id: uuid.UUID, since: date, until: date) -> list:
        """(month, total, sinking) rows of ALL spending in the window — the
        one spending definition (`SPENDING_ROW` with `counted_class_filter`,
        on-budget accounts, as `ReportService._spending_query` reads it
        unscoped), net of refunds, grouped by calendar month and by whether
        the row's category is a sinking fund.

        The shape `essential_spend_by_category_month` returns, so the runway's
        "all spending" month is composed by the same `essentials_at` as its
        Essentials and Cost of living months — same window, same spread
        setting — and the three bases differ only in which rows they count.
        """
        month = func.date_trunc(literal_column("'month'"), Transaction.date).label("month")
        sinking = IN_SINKING_FUND.label("sinking")
        q = (
            select(month, func.sum(Transaction.amount).label("total"), sinking)
            .select_from(Transaction)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.date >= since,
                Transaction.date <= until,
                SPENDING_ROW,
                ON_BUDGET_ACCOUNT,
                counted_class_filter(),
            )
            .group_by(month, sinking)
        )
        return list((await self.session.execute(apply_class_joins(q))).all())

    async def earliest_date(self, budget_id: uuid.UUID) -> date | None:
        """The oldest transaction in the budget, or None for an empty one.

        How far back any report can look. Deliberately not POSTED/CLEARED
        filtered and not restricted to parent rows: this answers "when does
        this budget's history start", and a pending or split row is still
        history. None means no history at all, not zero months.
        """
        result = await self.session.execute(
            select(func.min(Transaction.date)).where(
                Transaction.budget_id == budget_id,
                NOT_DELETED,
            )
        )
        return result.scalar_one_or_none()

    async def get_oldest_cleared_date_for_account(self, account_id: uuid.UUID) -> date | None:
        """Return the date of the oldest cleared or reconciled transaction on the account."""
        result = await self.session.execute(
            select(func.min(Transaction.date)).where(
                Transaction.account_id == account_id,
                Transaction.cleared.in_(["cleared", "reconciled"]),
                Transaction.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalar_one_or_none()

    async def has_rows_before(self, account_id: uuid.UUID, before: date) -> bool:
        """Whether the account holds any balance row dated before `before`.

        Asked of a first sync's fetch window: an account with rows older than
        the window already has a past — a YNAB migration, history typed by
        hand — and is never given an opening anchor (see
        `domain.bank_balance.anchor_verdict`).
        """
        result = await self.session.execute(
            select(Transaction.id)
            .where(Transaction.account_id == account_id, BALANCE_ROW, Transaction.date < before)
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def find_similar_transactions(
        self,
        account_id: uuid.UUID,
        amount: Decimal,
        txn_date: date,
        exclude_id: uuid.UUID | None = None,
        date_window_days: int = 3,
    ) -> list[Transaction]:
        """Find non-reconciled transactions with exact amount and within ±3 days."""
        from datetime import timedelta

        date_low = txn_date - timedelta(days=date_window_days)
        date_high = txn_date + timedelta(days=date_window_days)
        q = select(Transaction).where(
            Transaction.account_id == account_id,
            Transaction.amount == amount,
            Transaction.date.between(date_low, date_high),
            NOT_RECONCILED,
            MATCHABLE_ROW,
        )
        if exclude_id is not None:
            q = q.where(Transaction.id != exclude_id)
        # Nearest-first with a unique tiebreak: an unordered LIMIT could
        # arbitrarily evict the closest row when same-amount rows crowd the
        # window (daily coffee, weekly fill-ups).
        q = q.order_by(
            func.abs(Transaction.date - txn_date),
            Transaction.date.desc(),
            Transaction.id,
        )
        result = await self.session.execute(q.limit(5))
        return list(result.scalars().all())

    # One bind parameter per id — stay far from asyncpg's 32767 ceiling, which
    # a decade-long multi-account YNAB export can genuinely reach.
    _IMPORT_ID_CHUNK = 10_000

    async def get_existing_import_ids(
        self, budget_id: uuid.UUID, import_ids: list[str]
    ) -> set[str]:
        """Return the subset of import_ids that already exist in the database."""
        return set(await self.get_ids_by_import_id(budget_id, import_ids))

    async def get_ids_by_import_id(
        self, budget_id: uuid.UUID, import_ids: list[str]
    ) -> dict[str, uuid.UUID]:
        """The live row holding each of `import_ids` that one does, by import id.

        The CSV planner needs the row, not just the fact: a row a file line
        is already imported as is that line's, and no other line of the file
        may claim it as a match."""
        found: dict[str, uuid.UUID] = {}
        for i in range(0, len(import_ids), self._IMPORT_ID_CHUNK):
            chunk = import_ids[i : i + self._IMPORT_ID_CHUNK]
            result = await self.session.execute(
                select(Transaction.import_id, Transaction.id).where(
                    Transaction.budget_id == budget_id,
                    Transaction.import_id.in_(chunk),
                    NOT_DELETED,
                )
            )
            found.update({row[0]: row[1] for row in result.all() if row[0]})
        return found

    async def find_existing_match_candidates(
        self,
        account_id: uuid.UUID,
        amount: Decimal,
        txn_date: date,
        date_window_days: int = 5,
        limit: int = 5,
        exclude_ids: Collection[uuid.UUID] | None = None,
        include_provisional: bool = False,
        orphaned_feed_sync_ids: Collection[str] | None = None,
        orphaned_since: date | None = None,
        any_bank_state: bool = False,
    ) -> list[tuple[Transaction, str | None]]:
        """Return (Transaction, payee_name) candidates matching by exact amount and date window.

        The candidate pool for the dedup ladder (domain.matching.decide_match).
        Caller is responsible for scoring and selecting the best match.
        any_bank_state: offer every matchable row in the window whatever its
        bank link — the CSV import's pool. The two callers differ on purpose.
        A feed record must not claim a row another feed record already owns:
        that row's link is the feed's own identity, and taking it would merge
        two bank records into one. A bank file has no identity to collide —
        it is a second witness to what the feed already reported, and a row
        the sync linked is exactly the row a file line most often describes.
        When set, the state options below are ignored.
        exclude_ids: rows already claimed earlier in the same sync run — filtered
        before LIMIT so consumption can't starve the candidate pool.
        include_provisional: also offer PROVISIONALLY_LINKED rows (see
        txn_filters) — for a posted feed record, whose bank may have
        re-identified it since the pending record those rows were linked to.
        A row the user cleared ahead of the bank is NOT in that set and does
        not need to be: when its id is retired at posting, `orphaned_link`
        below offers it. See txn_filters.CLEARED_AHEAD_OF_BANK.
        orphaned_feed_sync_ids + orphaned_since: the feed's own ids for this
        account and the start of the window it was fetched for. Rows inside
        that window holding an id the feed did not report are offered too
        (txn_filters.orphaned_link), so an account whose bank re-issued its
        ids adopts them onto its existing rows instead of duplicating them.
        Both or neither.
        """
        from datetime import timedelta

        date_low = txn_date - timedelta(days=date_window_days)
        date_high = txn_date + timedelta(days=date_window_days)
        # Each state carries its own date bound. A row a person typed may sit
        # days from the bank's posting date, so those get the wide window; a
        # row the bank itself posted is compared on the bank's own date and
        # gets a tight one (see txn_filters.ADOPTION_DATE_WINDOW_DAYS).
        typed_window = Transaction.date.between(date_low, date_high)
        if any_bank_state:
            linked = typed_window
        else:
            states = [and_(BANK_UNLINKED, typed_window)]
            if include_provisional:
                states.append(and_(PROVISIONALLY_LINKED, typed_window))
            if orphaned_feed_sync_ids and orphaned_since is not None:
                states.append(orphaned_link(orphaned_feed_sync_ids, orphaned_since, txn_date))
            linked = or_(*states) if len(states) > 1 else states[0]
        query = (
            select(Transaction, Payee.name)
            .outerjoin(Payee, Transaction.payee_id == Payee.id)
            .where(
                Transaction.account_id == account_id,
                Transaction.amount == amount,
                linked,
                MATCHABLE_ROW,
            )
            # Nearest-first, so the LIMIT can't evict the true match when many
            # same-amount rows crowd the window (daily coffee, weekly fill-ups).
            # On the date the caller scores with — the bank's posting date
            # when the row has one — or the two disagree about "nearest".
            .order_by(
                func.abs(BANK_DATE - txn_date),
                Transaction.date.desc(),
            )
            .limit(limit)
        )
        if exclude_ids:
            query = query.where(Transaction.id.notin_(list(exclude_ids)))
        result = await self.session.execute(query)
        return [(row[0], row[1]) for row in result.all()]

    async def find_unclaimed_bank_rows(
        self,
        account_id: uuid.UUID,
        amount: Decimal,
        on: date,
        *,
        date_window_days: int,
        limit: int = 5,
    ) -> list[Transaction]:
        """The bank's own rows on the account that a row of this amount, dated
        `on`, might be the same transaction as — nearest first.

        The other direction of `find_existing_match_candidates`: that one is
        asked by a bank record looking for the person's row, this one by the
        person's row looking for bank records that would have looked for it.
        It only finds who to ask. Whether a pair is one transaction is still
        the ladder's, asked from the bank row's side
        (`TransactionMatchingService.decide_for_bank_row`).
        """
        from datetime import timedelta

        window = timedelta(days=date_window_days)
        result = await self.session.execute(
            self.with_computed(select(Transaction))
            .where(
                Transaction.account_id == account_id,
                BANK_AMOUNT == amount,
                BANK_DATE.between(on - window, on + window),
                UNCLAIMED_BANK_ROW,
            )
            .order_by(func.abs(BANK_DATE - on), Transaction.date.desc(), Transaction.id)
            .limit(limit)
        )
        return list(result.scalars().all())

    async def find_duplicate_candidate_pairs(
        self,
        account_id: uuid.UUID,
        date_window_days: int = 5,
        *,
        since: date | None = None,
        include_reconciled: bool = False,
    ) -> list[tuple[Transaction, str | None, Transaction, str | None]]:
        """Same-amount transaction pairs within a date window, paired in SQL.

        Replaces an O(n²) Python sweep: the self-join emits only pairs that
        already match on amount and date proximity; the caller scores payees.
        Returns (txn_a, payee_a_name, txn_b, payee_b_name) with a.id < b.id
        so each pair appears exactly once.

        `since` and `include_reconciled` are the scope the person asked for,
        not rules about what may merge (those are `domain.merging`'s, asked
        by the caller). Both rows must be dated on or after `since`. Without
        `include_reconciled` neither row may be reconciled: the statement
        already vouched for those, and a scan that paired years of settled
        history with itself buried the handful of rows worth a look.
        """
        from datetime import timedelta

        from sqlalchemy.orm import aliased

        other = aliased(Transaction)
        payee_a = aliased(Payee)
        payee_b = aliased(Payee)
        window = timedelta(days=date_window_days)

        result = await self.session.execute(
            select(Transaction, payee_a.name, other, payee_b.name)
            .join(
                other,
                and_(
                    other.account_id == Transaction.account_id,
                    other.amount == Transaction.amount,
                    other.id > Transaction.id,
                    other.date.between(Transaction.date - window, Transaction.date + window),
                    on_alias(MATCHABLE_ROW, other),
                ),
            )
            .outerjoin(payee_a, Transaction.payee_id == payee_a.id)
            .outerjoin(payee_b, other.payee_id == payee_b.id)
            .where(
                Transaction.account_id == account_id,
                MATCHABLE_ROW,
                # A merge must keep the structured row (split parent or
                # transfer leg), so a pair where BOTH sides are structured can
                # never be accepted — don't offer it for review at all.
                or_(
                    and_(
                        Transaction.is_split == False,  # noqa: E712
                        Transaction.transfer_id.is_(None),
                    ),
                    and_(
                        other.is_split == False,  # noqa: E712
                        other.transfer_id.is_(None),
                    ),
                ),
                *(() if since is None else (Transaction.date >= since, other.date >= since)),
                *(() if include_reconciled else (NOT_RECONCILED, on_alias(NOT_RECONCILED, other))),
            )
        )
        return [(row[0], row[1], row[2], row[3]) for row in result.all()]

    async def recent_categorized_for_payee(
        self,
        budget_id: uuid.UUID,
        payee_id: uuid.UUID,
    ) -> list[HistoryRow]:
        """The payee's `HISTORY_LIMIT` most recent categorised rows, newest
        first — the history `domain.category_guess.guess_category` scores.

        Ordered `date DESC, created_at DESC`: the "last" rule breaks a
        same-date tie the way auto-fill always has, so a payee it serves
        keeps the answer it had.

        Joined to `categories` rather than reading `category_id` alone: a
        deleted category still sits on the rows it was deleted from until the
        hygiene repair runs, and handing it back here re-filed every new
        transaction for that payee into an envelope the budget no longer
        shows — the orphan population growing on its own.

        `IS_CATEGORIZABLE` for the same reason and a sharper one:
        `TransactionService.create` validates the category the *caller*
        supplied, then resolves this one afterwards. Inheriting somewhere the
        guard refuses would walk straight past it — and one historical bad row
        would then re-file every future transaction for that payee into money
        the budget cannot show. It is the whole rule rather than the card term
        alone because an archived envelope strands a row exactly as well as a
        card's does, and there is no longer a grid toggle to find it behind.
        """
        result = await self.session.execute(
            select(Transaction.date, Transaction.amount, Transaction.category_id)
            .join(Category, Transaction.category_id == Category.id)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.payee_id == payee_id,
                Transaction.category_id.isnot(None),
                Transaction.is_deleted == False,  # noqa: E712
                Category.is_deleted == False,  # noqa: E712
                IS_CATEGORIZABLE,
            )
            # `id` last only so rows inserted in one statement (one
            # `created_at`) come back in a stable order run to run.
            .order_by(Transaction.date.desc(), Transaction.created_at.desc(), Transaction.id.desc())
            .limit(HISTORY_LIMIT)
        )
        return [HistoryRow(row[0], row[1], row[2]) for row in result.all()]

    async def get_most_recent_payee_for_category(
        self,
        budget_id: uuid.UUID,
        category_id: uuid.UUID,
    ) -> tuple[uuid.UUID, str] | None:
        """Find the payee from the most recent transaction in this category.

        Transfer payees are excluded — prefill should suggest a merchant,
        not the other side of an account transfer.
        """
        result = await self.session.execute(
            select(Transaction.payee_id, Payee.name)
            .join(Payee, Payee.id == Transaction.payee_id)
            .where(
                Transaction.budget_id == budget_id,
                Transaction.category_id == category_id,
                Transaction.is_deleted == False,  # noqa: E712
                Payee.transfer_account_id.is_(None),
            )
            .order_by(Transaction.date.desc(), Transaction.created_at.desc())
            .limit(1)
        )
        row = result.first()
        return (row[0], row[1]) if row else None

    async def get_for_budget(
        self,
        budget_id: uuid.UUID,
        start_date: date | None = None,
        end_date: date | None = None,
        category_id: uuid.UUID | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> list[Transaction]:
        q = select(Transaction).where(
            Transaction.budget_id == budget_id,
            Transaction.is_deleted == False,  # noqa: E712
            Transaction.parent_transaction_id.is_(None),
        )
        if start_date:
            q = q.where(Transaction.date >= start_date)
        if end_date:
            q = q.where(Transaction.date <= end_date)
        if category_id:
            q = q.where(Transaction.category_id == category_id)
        q = q.order_by(Transaction.date.desc(), Transaction.id.desc()).limit(limit).offset(offset)
        result = await self.session.execute(q)
        return list(result.scalars().all())
