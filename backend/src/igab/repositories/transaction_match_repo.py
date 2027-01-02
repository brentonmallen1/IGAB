import uuid

from sqlalchemy import ColumnElement, Select, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from igab.db.models import Transaction, TransactionMatch
from igab.repositories.txn_filters import NOT_DELETED, may_be_one_bank_record, on_alias

_manual = aliased(Transaction)


def _pending_live_pairs(scope: ColumnElement[bool]) -> Select[tuple[TransactionMatch]]:
    """Pending matches that are still a question, oldest first: both rows
    exist, and at most one of them is tied to a bank transaction.

    Both sides, not just the synced one. Undoing the import or sync that
    queued a pair deletes the row it created and leaves the match row behind;
    a review item for a row that is gone is a question nobody can answer, and
    accepting it only ever rejected it. The deleted side may come back (redo
    restores it), so the match is left pending rather than rejected — it is
    simply not offered while either row is gone.

    A pair can come to hold two bank ids (`may_be_one_bank_record`): the entry
    is linked to its own bank record after the pair was asked about. Left
    pending for the same reason as above — undoing that link makes it a
    question again.

    `scope` filters on the synced row (`Transaction`).
    """
    return (
        select(TransactionMatch)
        .join(Transaction, TransactionMatch.synced_transaction_id == Transaction.id)
        .join(_manual, TransactionMatch.manual_transaction_id == _manual.id)
        .where(
            scope,
            TransactionMatch.status == "pending",
            NOT_DELETED,
            on_alias(NOT_DELETED, _manual),
            may_be_one_bank_record(Transaction, _manual),
        )
        .order_by(TransactionMatch.created_at)
    )


class TransactionMatchRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def create(
        self,
        synced_transaction_id: uuid.UUID,
        manual_transaction_id: uuid.UUID,
        confidence_score: float,
        status: str = "pending",
    ) -> TransactionMatch:
        obj = TransactionMatch(
            synced_transaction_id=synced_transaction_id,
            manual_transaction_id=manual_transaction_id,
            confidence_score=confidence_score,
            status=status,
        )
        self.session.add(obj)
        await self.session.flush()
        await self.session.refresh(obj)
        return obj

    async def get(self, match_id: uuid.UUID) -> TransactionMatch | None:
        result = await self.session.execute(
            select(TransactionMatch).where(TransactionMatch.id == match_id)
        )
        return result.scalar_one_or_none()

    async def get_pending_for_budget(self, budget_id: uuid.UUID) -> list[TransactionMatch]:
        result = await self.session.execute(_pending_live_pairs(Transaction.budget_id == budget_id))
        return list(result.scalars().all())

    async def get_pending_for_account(self, account_id: uuid.UUID) -> list[TransactionMatch]:
        result = await self.session.execute(
            _pending_live_pairs(Transaction.account_id == account_id)
        )
        return list(result.scalars().all())

    async def has_open_pair(self, bank_row_id: uuid.UUID) -> bool:
        """Is this bank row already one side of a question on the queue?"""
        result = await self.session.execute(
            _pending_live_pairs(Transaction.id == bank_row_id).limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def get_for_pair(
        self, txn_a_id: uuid.UUID, txn_b_id: uuid.UUID
    ) -> TransactionMatch | None:
        """The pair's record, whichever side each row is on and whatever was
        answered."""
        result = await self.session.execute(
            select(TransactionMatch).where(
                (
                    (TransactionMatch.synced_transaction_id == txn_a_id)
                    & (TransactionMatch.manual_transaction_id == txn_b_id)
                )
                | (
                    (TransactionMatch.synced_transaction_id == txn_b_id)
                    & (TransactionMatch.manual_transaction_id == txn_a_id)
                )
            )
        )
        return result.scalar_one_or_none()

    async def exists_for_pair(self, txn_a_id: uuid.UUID, txn_b_id: uuid.UUID) -> bool:
        return await self.get_for_pair(txn_a_id, txn_b_id) is not None

    async def rejected_partner_ids(self, transaction_id: uuid.UUID) -> set[uuid.UUID]:
        """Every row this one has been answered "not the same transaction"
        against, whichever side of the pair it was on.

        A rejection is remembered so the pair is never proposed again
        (`exists_for_pair`). This is the other half of remembering it: the
        rejected partner must not be offered to the ladder as a candidate
        either, or it goes on competing — and, being the nearest same-amount
        row, winning — against the row that really is the match.
        """
        result = await self.session.execute(
            select(
                TransactionMatch.synced_transaction_id, TransactionMatch.manual_transaction_id
            ).where(
                TransactionMatch.status == "rejected",
                (TransactionMatch.synced_transaction_id == transaction_id)
                | (TransactionMatch.manual_transaction_id == transaction_id),
            )
        )
        return {manual if synced == transaction_id else synced for synced, manual in result.all()}

    async def has_abandoned_pair(self, bank_row_id: uuid.UUID) -> bool:
        """Was this bank row once paired with a row that is now gone, without
        the pair ever being accepted?

        What an automatic merge taken back looks like afterwards: undo
        restores the bank row, removes the entry, and returns the accept to
        an open question about a row that no longer exists. (So does a pair
        whose entry the person deleted while it was still a question.) It is
        the only trace of "I did not want those two put together" — typing
        the entry again makes a new row, with no rejection against its name.
        """
        result = await self.session.execute(
            select(TransactionMatch.id)
            .join(_manual, TransactionMatch.manual_transaction_id == _manual.id)
            .where(
                TransactionMatch.synced_transaction_id == bank_row_id,
                TransactionMatch.status != "accepted",
                on_alias(Transaction.is_deleted == True, _manual),  # noqa: E712
            )
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def cancel_pending_for_transaction(self, transaction_id: uuid.UUID) -> int:
        """Reject all pending matches touching a transaction (delete/merge flows)."""
        from sqlalchemy import update

        result = await self.session.execute(
            update(TransactionMatch)
            .where(
                TransactionMatch.status == "pending",
                (TransactionMatch.synced_transaction_id == transaction_id)
                | (TransactionMatch.manual_transaction_id == transaction_id),
            )
            .values(status="rejected")
        )
        await self.session.flush()
        return int(getattr(result, "rowcount", 0) or 0)

    async def update_status(self, match_id: uuid.UUID, status: str) -> TransactionMatch:
        from sqlalchemy import update

        await self.session.execute(
            update(TransactionMatch).where(TransactionMatch.id == match_id).values(status=status)
        )
        await self.session.flush()
        result = await self.session.execute(
            select(TransactionMatch).where(TransactionMatch.id == match_id)
        )
        return result.scalar_one()
