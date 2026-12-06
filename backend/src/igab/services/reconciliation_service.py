import uuid
from datetime import UTC
from decimal import Decimal

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Account, ReconciliationSnapshot, Transaction
from igab.domain.exceptions import IGABError
from igab.domain.payee_names import RECONCILIATION_ADJUSTMENT_PAYEE
from igab.repositories.account_repo import AccountRepository
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.reconciliation_repo import ReconciliationRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.repositories.txn_filters import (
    BALANCE_ROW,
    CLEARED,
    IN_REVIEW_CLEARED,
    PENDING_ROW,
    awaiting_reconcile,
    not_future,
)
from igab.services.change_log import ChangeRecorder, serialize_value, snapshot
from igab.services.transaction_service import TransactionCreate, TransactionService
from igab.utils.clock import today_utc


class ReconciliationBlocked(IGABError):
    """Raised when a reconciliation would lock in a cleared balance that a
    pending duplicate review is counting twice — see `get_status`."""


def _refuse_while_in_review(count: int) -> None:
    if count == 1:
        raise ReconciliationBlocked(
            "1 possible duplicate on this account is waiting in review — settle it "
            "first, or the reconciliation will count it twice."
        )
    if count > 1:
        raise ReconciliationBlocked(
            f"{count} possible duplicates on this account are waiting in review — settle "
            "them first, or the reconciliation will count them twice."
        )


class ReconciliationService:
    def __init__(
        self,
        session: AsyncSession,
        repo: ReconciliationRepository,
        account_repo: AccountRepository,
        payee_repo: PayeeRepository,
        transaction_repo: TransactionRepository,
        transaction_service: TransactionService,
    ) -> None:
        self.session = session
        self.repo = repo
        self.account_repo = account_repo
        self.payee_repo = payee_repo
        self.transaction_repo = transaction_repo
        self.transaction_service = transaction_service
        # Finishing a reconciliation records (change_log.py): it retroactively
        # LOCKS rows against undo, so being invisible in Activity meant the
        # user met "reconciled transactions cannot be removed" with no log
        # entry explaining when the lock happened — and no way back.
        self.changes = ChangeRecorder(session)

    async def get_status(self, account_id: uuid.UUID) -> dict:
        """Return current cleared balance and uncleared transaction count for the account.

        Future-dated transactions are excluded everywhere: a bank statement
        can only reflect what has already happened, so a future-dated cleared
        transaction would skew the cleared balance and manufacture a bogus
        adjustment against the statement.

        `in_review_count` is the cleared rows a pending duplicate review holds
        beside the bank's own copy (txn_filters.IN_REVIEW_CLEARED — the slice
        drift reports as `in_review`). While one is open the cleared balance
        counts that money twice, so reconciling to the bank's statement wrote
        an adjustment of minus the doubles; accepting the merges afterwards
        left the ledger short by the same amount, on an account now
        reconciled — a permanent drift fault. `finish` and `create_adjustment`
        refuse until the count is zero rather than subtract the slice: the
        review is what decides which copy is real (a merge keeps the bank's
        amount), so the honest figure does not exist until it is answered.
        """
        from sqlalchemy import func

        as_of = today_utc()

        cleared_result = await self.session.execute(
            select(func.coalesce(func.sum(Transaction.amount), 0)).where(
                Transaction.account_id == account_id,
                BALANCE_ROW,
                CLEARED,
                not_future(as_of),
            )
        )
        cleared_balance = Decimal(str(cleared_result.scalar_one()))

        # The uncleared half of `awaiting_reconcile` — the rows the header
        # counts to decide whether Reconcile has work. Composed from it rather
        # than respelled, so the button and this screen cannot count two sets:
        # the other half is the cleared rows this reconcile will sign off.
        uncleared_result = await self.session.execute(
            select(func.count(Transaction.id)).where(
                Transaction.account_id == account_id,
                awaiting_reconcile(as_of),
                Transaction.cleared == "uncleared",
            )
        )
        uncleared_count = uncleared_result.scalar_one()

        pending_result = await self.session.execute(
            select(func.count(Transaction.id)).where(
                Transaction.account_id == account_id,
                PENDING_ROW,
                not_future(as_of),
            )
        )
        pending_count = pending_result.scalar_one()

        in_review_result = await self.session.execute(
            select(func.count(Transaction.id)).where(
                Transaction.account_id == account_id,
                IN_REVIEW_CLEARED,
                not_future(as_of),
            )
        )
        in_review_count = in_review_result.scalar_one()

        return {
            "cleared_balance": cleared_balance,
            "uncleared_count": uncleared_count,
            "pending_count": pending_count,
            "in_review_count": in_review_count,
        }

    async def create_adjustment(
        self,
        account_id: uuid.UUID,
        adjustment_amount: Decimal,
    ) -> Transaction:
        """Create a cleared adjustment transaction to bring the account into balance.

        Refused while a duplicate review is open, like `finish`: the
        difference it would cover is the doubled money itself.
        """
        status = await self.get_status(account_id)
        _refuse_while_in_review(status["in_review_count"])
        return await self._write_adjustment(account_id, adjustment_amount)

    async def _write_adjustment(
        self, account_id: uuid.UUID, adjustment_amount: Decimal
    ) -> Transaction:
        account = await self.account_repo.get_or_raise(account_id)
        payee = await self.payee_repo.find_or_create(
            account.budget_id, RECONCILIATION_ADJUSTMENT_PAYEE
        )
        # Through the service, not the repo: an adjustment moves real money
        # and belongs in the change log like any other transaction, so the
        # user can undo it. Left uncategorized on purpose — on a budget
        # account that lands the difference in Ready to Assign.
        return await self.transaction_service.create(
            account.budget_id,
            TransactionCreate(
                account_id=account_id,
                date=today_utc(),
                amount=adjustment_amount,
                payee_id=payee.id,
                category_id=None,
                memo="Entered automatically by IGAB",
                cleared="cleared",
                approved=True,
                auto_categorize=False,
            ),
        )

    async def finish(
        self,
        account_id: uuid.UUID,
        statement_balance: Decimal,
        adjustment_transaction_id: uuid.UUID | None = None,
    ) -> ReconciliationSnapshot:
        """Mark all cleared transactions as reconciled — approving any that
        were still waiting for it — and save a snapshot.

        The cleared balance is recomputed HERE (not trusted from the UI): any
        transaction that slipped in between the status call and finish would
        otherwise be silently swept into a reconciliation that doesn't match
        the statement. If the recomputed balance still differs, an adjustment
        transaction is created automatically so reconciliation always locks
        an account that agrees with the bank statement.

        Refused, before anything is written, while a duplicate review is
        holding cleared rows — see `get_status`.
        """
        status = await self.get_status(account_id)
        _refuse_while_in_review(status["in_review_count"])
        cleared_balance = status["cleared_balance"]

        # One batch across both recorders (batch_id is just a column): ⌘Z
        # after finishing takes back the lock, the account's stamp, AND the
        # adjustment transaction — the unreconcile people ask for.
        with self.transaction_service.changes.batch() as batch_id:
            difference = statement_balance - cleared_balance
            if difference != 0:
                adjustment = await self._write_adjustment(account_id, difference)
                adjustment_transaction_id = adjustment.id

            # `_transaction_ids` names exactly the rows about to be locked, so
            # undo flips back precisely those and nothing reconciled earlier.
            lock_clauses = (
                Transaction.account_id == account_id,
                Transaction.is_deleted == False,  # noqa: E712
                Transaction.cleared == "cleared",
                Transaction.date <= today_utc(),
            )
            locking = (
                await self.session.execute(
                    select(Transaction.id, Transaction.approved).where(*lock_clauses)
                )
            ).all()
            locked_ids = [str(row.id) for row in locking]
            # Approved by this finish, named so undo hands back exactly these.
            approved_ids = [str(row.id) for row in locking if not row.approved]

            # Mark all cleared → reconciled (includes the fresh adjustment).
            # Future-dated cleared transactions stay merely "cleared": they were
            # excluded from the balance above, so locking them as reconciled
            # would bless amounts the statement never confirmed.
            #
            # Locking a row approves it. Agreeing that the statement matches
            # IS the review a bank-fed row was waiting for, and a row left
            # `reconciled` and unapproved read in the register as still
            # wanting attention — the status ladder ranks unapproved above
            # reconciled — so a finished reconciliation looked unfinished.
            # A row still missing a category keeps saying so; that is a
            # different question and the statement does not answer it.
            await self.session.execute(
                update(Transaction).where(*lock_clauses).values(cleared="reconciled", approved=True)
            )

            # Update account reconciliation metadata
            from datetime import datetime

            account = await self.account_repo.get_or_raise(account_id)
            stamp_before = {
                "last_reconciled_at": serialize_value(account.last_reconciled_at),
                "last_reconciled_balance": serialize_value(account.last_reconciled_balance),
            }
            reconciled_at = datetime.now(tz=UTC)
            await self.session.execute(
                update(Account)
                .where(Account.id == account_id)
                .values(
                    last_reconciled_at=reconciled_at,
                    last_reconciled_balance=statement_balance,
                )
            )

            row = await self.repo.create(
                account_id=account_id,
                statement_balance=statement_balance,
                cleared_balance=cleared_balance,
                adjustment_amount=difference,
                adjustment_transaction_id=adjustment_transaction_id,
            )
            await self.changes.record(
                budget_id=account.budget_id,
                entity_type="reconciliation",
                entity_id=row.id,
                action="create",
                after={
                    **snapshot("reconciliation", row),
                    "_transaction_ids": locked_ids,
                    "_approved_ids": approved_ids,
                    "_account_before": stamp_before,
                    "_account_after": {
                        "last_reconciled_at": serialize_value(reconciled_at),
                        "last_reconciled_balance": serialize_value(statement_balance),
                    },
                },
                batch_id=batch_id,
            )
            await self.session.flush()
        return row

    async def get_history(self, account_id: uuid.UUID) -> list[ReconciliationSnapshot]:
        return await self.repo.get_history(account_id)
