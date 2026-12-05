"""Transaction matching service.

The review queue for pairs that may be one transaction: accepting, rejecting,
and the on-demand duplicate scan. Which pairs the sync queues is the ladder's
(`domain.matching.decide_match`). Accepting is a merge —
TransactionService.merge, the one merge — so the review queue and the user's
explicit merge cannot drift.
"""

import uuid
from datetime import date
from typing import TYPE_CHECKING

from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Transaction
from igab.domain.matching import payee_similarity
from igab.domain.merging import MergeKeep
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.transaction_match_repo import TransactionMatchRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match

if TYPE_CHECKING:
    from igab.services.transaction_service import TransactionService

#: "How far apart two postings may be and still look like one transaction"
#: for the SCAN — its own window, not the sync ladder's: the scan asks a
#: different question (how far to look for a pair worth showing someone) and
#: pairs with its own threshold. Named rather than shared.
SCAN_REVIEW_THRESHOLD = 0.55
SCAN_DATE_WINDOW_DAYS = 5


#: What a missing payee counts for in the scan. Zero rather than neutral: it
#: compares two rows already in the register, and a row with no payee is not
#: evidence of anything. The sync ladder answers the same question with 0.5
#: (domain.matching.DEDUP_UNKNOWN_PAYEE_SCORE) for a different reason.
_UNKNOWN_PAYEE_SCORE = 0.0


def _payee_similarity(a: str, b: str) -> float:
    return payee_similarity(a, b, unknown=_UNKNOWN_PAYEE_SCORE)


class TransactionMatchingService:
    def __init__(
        self,
        session: AsyncSession,
        txn_repo: TransactionRepository,
        match_repo: TransactionMatchRepository,
        payee_repo: PayeeRepository,
        txn_service: "TransactionService",
    ) -> None:
        self.session = session
        self.txn_repo = txn_repo
        self.match_repo = match_repo
        self.payee_repo = payee_repo
        self.txn_service = txn_service
        # Match decisions record (change_log.py): accept merges — the merge
        # itself already recorded, but the pair's dismissal did not — and
        # reject permanently dismisses a duplicate pair. Both are a person
        # deciding. Scan-created match rows stay unrecorded: proposals.
        self.changes = ChangeRecorder(session)

    async def _accept_link(
        self,
        synced_txn: Transaction,
        manual_txn: Transaction,
        confidence: float,
        keep: MergeKeep | None = None,
    ) -> None:
        """Merge the pair down to one row — TransactionService.merge is the one
        merge; who survives and what the bank row contributes are decided
        there (domain.merging, domain.bank_posting)."""
        if synced_txn.id == manual_txn.id:
            return  # a transaction can never be its own duplicate
        if synced_txn.is_deleted or manual_txn.is_deleted:
            return  # stale match — one side is already gone
        await self.txn_service.merge(
            synced_txn.budget_id, [synced_txn.id, manual_txn.id], keep=keep
        )

    async def accept_match(self, match_id: uuid.UUID, keep: MergeKeep | None = None) -> None:
        """Accept the pair as one transaction. `keep` is the review's picks
        for the fields the two rows disagree on — `TransactionService.merge`'s
        own argument, passed through."""
        match = await self.match_repo.get(match_id)
        if match is None or match.status == "accepted":
            return
        from sqlalchemy import select

        synced = (
            await self.session.execute(
                select(Transaction).where(Transaction.id == match.synced_transaction_id)
            )
        ).scalar_one_or_none()
        manual = (
            await self.session.execute(
                select(Transaction).where(Transaction.id == match.manual_transaction_id)
            )
        ).scalar_one_or_none()
        before = snapshot("transaction_match", match)
        # One batch across both recorders: undoing the accept restores the
        # merged pair AND puts the match back to pending for re-decision.
        with self.txn_service.changes.batch() as batch_id:
            if synced is None or manual is None or synced.is_deleted or manual.is_deleted:
                await self.match_repo.update_status(match_id, "rejected")
            else:
                await self._accept_link(synced, manual, float(match.confidence_score), keep)
                await self.match_repo.update_status(match_id, "accepted")
            await self._record_match_decision(match, before, batch_id=batch_id)

    async def reject_match(self, match_id: uuid.UUID) -> None:
        match = await self.match_repo.get(match_id)
        if match is None:
            return
        before = snapshot("transaction_match", match)
        await self.match_repo.update_status(match_id, "rejected")
        await self._record_match_decision(match, before)

    async def _record_match_decision(
        self, match, before: dict, batch_id: uuid.UUID | None = None
    ) -> None:
        refreshed = await self.match_repo.get(match.id)
        if refreshed is None:
            return
        after = snapshot("transaction_match", refreshed)
        if not snapshots_match(after, before):  # no-op decisions record nothing
            return
        # The match row carries no budget; file under the synced side's.
        txn = await self.session.get(Transaction, match.synced_transaction_id)
        if txn is None:
            return
        await self.changes.record(
            budget_id=txn.budget_id,
            entity_type="transaction_match",
            entity_id=match.id,
            action="update",
            before=before,
            after=after,
            batch_id=batch_id,
        )

    async def scan_for_duplicates(
        self,
        account_id: uuid.UUID,
        *,
        since: date | None = None,
        include_reconciled: bool = False,
    ) -> int:
        """Scan account transactions for potential duplicates.

        Candidate pairs come pre-filtered from SQL (same amount, date within
        the window, and the scope asked for — `since`, `include_reconciled`);
        Python only scores payee similarity. Returns count of new matches
        created.

        A pair the merge would refuse is never queued (`may_merge`: two
        reconciled rows, two bank records with different ids). The scan used
        to queue them anyway — two real charges of one amount in one week
        from the same feed — and the review could then only ever answer
        "keep separate", one pair at a time, on an account that would not
        reconcile until every one was answered.
        """
        pairs = await self.txn_repo.find_duplicate_candidate_pairs(
            account_id,
            date_window_days=SCAN_DATE_WINDOW_DAYS,
            since=since,
            include_reconciled=include_reconciled,
        )
        created = 0

        for txn_a, payee_a, txn_b, payee_b in pairs:
            date_delta = abs((txn_a.date - txn_b.date).days)
            date_score = 1.0 - (date_delta / (SCAN_DATE_WINDOW_DAYS + 1))
            payee_score = _payee_similarity(payee_a or "", payee_b or "")
            score = round(date_score * 0.65 + payee_score * 0.35, 4)

            if score < SCAN_REVIEW_THRESHOLD:
                continue
            if not await self.txn_service.may_merge(txn_a, txn_b):
                continue
            if await self.match_repo.exists_for_pair(txn_a.id, txn_b.id):
                continue

            # Treat the newer transaction as "synced" (the potential duplicate)
            synced, manual = (txn_a, txn_b) if txn_a.date >= txn_b.date else (txn_b, txn_a)
            await self.match_repo.create(
                synced_transaction_id=synced.id,
                manual_transaction_id=manual.id,
                confidence_score=score,
            )
            created += 1

        return created

    async def reject_all_pending(self, account_id: uuid.UUID) -> tuple[int, uuid.UUID | None]:
        """Answer every open pair on the account "keep separate", as one
        change: (how many, the batch to undo them by).

        The way out of a review queue that is all false alarms. Each pair is
        the same decision `reject_match` makes — rejected, remembered, never
        proposed again — recorded together so one undo reopens the lot.
        """
        matches = await self.match_repo.get_pending_for_account(account_id)
        if not matches:
            return 0, None
        with self.changes.batch() as batch_id:
            for match in matches:
                before = snapshot("transaction_match", match)
                await self.match_repo.update_status(match.id, "rejected")
                await self._record_match_decision(match, before, batch_id=batch_id)
        return len(matches), batch_id


def build_transaction_matching_service(
    session: AsyncSession, txn_service: "TransactionService"
) -> TransactionMatchingService:
    """The matching service over one session, sharing the caller's
    TransactionService so every accept goes through the same merge (and the
    same change-log actor)."""
    return TransactionMatchingService(
        session,
        TransactionRepository(session),
        TransactionMatchRepository(session),
        PayeeRepository(session),
        txn_service,
    )
