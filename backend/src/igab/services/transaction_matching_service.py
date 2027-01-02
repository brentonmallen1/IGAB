"""Transaction matching service.

The review queue for pairs that may be one transaction: accepting, rejecting,
and the on-demand duplicate scan. Which pairs the sync queues is the ladder's
(`domain.matching.decide_match`). Accepting is a merge —
TransactionService.merge, the one merge — so the review queue and the user's
explicit merge cannot drift.

It also asks the ladder's question from the other side: `match_entered`, for
a row written after the bank's copy of it is already in the register. Same
candidate search, same ladder, same merge — see `domain.matching`.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date
from typing import TYPE_CHECKING, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Transaction
from igab.domain.bank_posting import FeedRecord
from igab.domain.exceptions import InvariantViolation
from igab.domain.matching import (
    DEDUP_DATE_WINDOW_DAYS,
    BankClaim,
    MatchCandidate,
    MatchDecision,
    decide_match,
    payee_similarity,
    reverse_match_mode,
    settle_claims,
)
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


@dataclass(frozen=True)
class BankMatchOutcome:
    """What matching did with an entered row and the bank's copy of it."""

    #: `merged`: the bank's copy was folded into the entered row, which now
    #: carries its bank link. `review`: the pair was queued as a question.
    action: Literal["merged", "review"]
    entered_id: uuid.UUID
    bank_row_id: uuid.UUID
    match_id: uuid.UUID
    score: float
    #: The change-log batch the merge was recorded under — the caller's own
    #: when it holds one, so an entry and its merge undo together. None for a
    #: review, which changed neither row.
    batch_id: uuid.UUID | None = None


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
        keep: MergeKeep | None = None,
        *,
        source: str = "manual",
    ) -> None:
        """Merge the pair down to one row — TransactionService.merge is the one
        merge; who survives and what the bank row contributes are decided
        there (domain.merging, domain.bank_posting)."""
        if synced_txn.id == manual_txn.id:
            return  # a transaction can never be its own duplicate
        if synced_txn.is_deleted or manual_txn.is_deleted:
            return  # stale match — one side is already gone
        await self.txn_service.merge(
            synced_txn.budget_id, [synced_txn.id, manual_txn.id], keep=keep, source=source
        )

    async def accept_match(
        self, match_id: uuid.UUID, keep: MergeKeep | None = None, *, source: str = "manual"
    ) -> uuid.UUID | None:
        """Accept the pair as one transaction. `keep` is the review's picks
        for the fields the two rows disagree on — `TransactionService.merge`'s
        own argument, passed through.

        `source` is who decided: a person in the review, or the app itself
        (`_settle_pair`, on the ladder's say-so). Returns the batch the accept
        was recorded under, None when there was nothing to accept.
        """
        match = await self.match_repo.get(match_id)
        if match is None or match.status == "accepted":
            return None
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
                await self._accept_link(synced, manual, keep, source=source)
                await self.match_repo.update_status(match_id, "accepted")
            await self._record_match_decision(match, before, batch_id=batch_id, source=source)
        return batch_id

    # ─── The ladder, asked from the bank row's side ──────────────────────────

    async def decide_for_bank_row(
        self, bank_row: Transaction, *, exclude_ids: Collection[uuid.UUID] = ()
    ) -> tuple[MatchDecision, dict[uuid.UUID, Transaction]]:
        """What the ladder says of a bank row that is already in the register,
        were it arriving now: the decision, and the candidates it was made
        over.

        The sync's own two steps — `find_existing_match_candidates`, then
        `decide_match` — over the record `FeedRecord.from_transaction` reads
        back off the row. Nothing here scores or ranks; that is the point.

        Rows this one was already answered "not the same" against are left
        out of the pool (`rejected_partner_ids`), with whatever the caller
        has claimed elsewhere in the same run.
        """
        feed = FeedRecord.from_transaction(bank_row)
        excluded = {
            bank_row.id,
            *exclude_ids,
            *await self.match_repo.rejected_partner_ids(bank_row.id),
        }
        candidates = await self.txn_repo.find_existing_match_candidates(
            bank_row.account_id,
            feed.amount,
            feed.date,
            date_window_days=DEDUP_DATE_WINDOW_DAYS,
            exclude_ids=excluded,
            include_provisional=feed.posted,
        )
        decision = decide_match(
            feed.payee,
            feed.date,
            feed.posted,
            [MatchCandidate.from_row(txn, payee_name) for txn, payee_name in candidates],
        )
        return decision, {txn.id: txn for txn, _ in candidates}

    async def match_entered(
        self, entered: Transaction, *, source: str = "manual"
    ) -> BankMatchOutcome | None:
        """A row was just entered, or its amount, date or account just
        changed: is the bank's copy of it already here?

        Every bank row of its amount nearby is asked the ladder's question
        (`decide_for_bank_row`); the entered row is matched only to one whose
        decision picks it, and `settle_claims` says which when several do.
        What then happens is `reverse_match_mode`'s by the row's origin — fold
        the bank's copy in, or only ask.

        Called by name at each place a row is entered (the create and update
        endpoints, a schedule posting, an AI entry) and never from inside
        `TransactionService.create`: a file import, the sync's own rows, an
        opening balance, a reconcile adjustment and an undo's restore all
        come through there, and none of them is a person saying "this
        happened".

        A transfer is entered once and written twice, and the bank reports
        each side on its own account, so the other leg is asked about too.
        What comes back is the outcome for the row that was entered.

        A row that already carries a bank id is matched already. None when
        nothing was done.
        """
        outcome = await self._match_one_entered(entered, source=source)
        if entered.transfer_id is not None and not entered.is_deleted:
            partner = await self.txn_repo.get(entered.transfer_id)
            if partner is not None:
                await self._match_one_entered(partner, source=source)
        return outcome

    async def _match_one_entered(
        self, entered: Transaction, *, source: str
    ) -> BankMatchOutcome | None:
        mode = reverse_match_mode(entered.created_via)
        if mode is None:
            return None
        if entered.is_deleted or entered.parent_transaction_id is not None:
            return None
        if entered.sync_id is not None:
            return None
        bank_rows = await self.txn_repo.find_unclaimed_bank_rows(
            entered.account_id,
            entered.amount,
            entered.date,
            date_window_days=DEDUP_DATE_WINDOW_DAYS,
        )
        claimants: dict[uuid.UUID, Transaction] = {}
        claims: list[BankClaim] = []
        for bank_row in bank_rows:
            decision, _ = await self.decide_for_bank_row(bank_row)
            if decision.candidate_id == entered.id:
                claimants[bank_row.id] = bank_row
                claims.append(BankClaim(bank_row.id, decision))
        settled = settle_claims(claims)
        if settled is None:
            return None
        claim, action = settled
        return await self._settle_pair(
            claimants[claim.bank_row_id],
            entered,
            claim.decision,
            merge=action == "auto" and mode == "merge",
            source=source,
        )

    async def match_bank_row(
        self,
        bank_row: Transaction,
        *,
        exclude_ids: Collection[uuid.UUID] = (),
        source: str = "system",
    ) -> BankMatchOutcome | None:
        """A bank row already in the register has changed — a hold posted —
        so ask the ladder for it again.

        `match_entered` from the other end: there the entry is new and the
        bank rows around it are asked; here one bank row is asked and the
        entry it picks is the entered side. What may then happen to that
        entry is the same rule by its origin (`reverse_match_mode`), through
        the same `_settle_pair`. None when it picks nothing, or picks a row
        that is never the entered side.

        A bank row with a question already open may settle it but never opens
        a second: of two identical entries the ladder can pick the other one
        this time, and one bank row cannot be a duplicate of both.
        """
        if reverse_match_mode(bank_row.created_via) is not None:
            return None  # not the bank's own row: it is asked about, never asks
        decision, candidates = await self.decide_for_bank_row(bank_row, exclude_ids=exclude_ids)
        entered = candidates.get(decision.candidate_id) if decision.candidate_id else None
        if entered is None:
            return None
        mode = reverse_match_mode(entered.created_via)
        if mode is None:
            return None
        return await self._settle_pair(
            bank_row,
            entered,
            decision,
            merge=decision.action == "auto" and mode == "merge",
            ask=not await self.match_repo.has_open_pair(bank_row.id),
            source=source,
        )

    async def _settle_pair(
        self,
        bank_row: Transaction,
        entered: Transaction,
        decision: MatchDecision,
        *,
        merge: bool,
        ask: bool = True,
        source: str,
    ) -> BankMatchOutcome | None:
        """Act on a pair the ladder put together: fold the bank's copy into
        the entered row, or queue the question (only where `ask` allows a new
        one).

        Either way the pair gets its match record first, and a merge is that
        record being accepted — `accept_match`, the review's own path, in
        whatever batch the caller holds. So an automatic merge leaves the
        same trace a reviewed one does, and taking it back leaves one too
        (`_may_fold`).

        A pair that has been answered is left exactly as it is. One still
        open is settled when the ladder can now merge it — it was asked about
        while the bank's row was a hold — and is otherwise not asked twice.
        """
        match = await self.match_repo.get_for_pair(bank_row.id, entered.id)
        if match is not None and match.status != "pending":
            return None
        fold = merge and await self._may_fold(bank_row, entered)
        if not fold and (match is not None or not ask):
            return None
        if match is None:
            match = await self.match_repo.create(
                synced_transaction_id=bank_row.id,
                manual_transaction_id=entered.id,
                confidence_score=decision.score,
            )
        batch_id = await self.accept_match(match.id, source=source) if fold else None
        return BankMatchOutcome(
            action="merged" if batch_id is not None else "review",
            entered_id=entered.id,
            bank_row_id=bank_row.id,
            match_id=match.id,
            score=decision.score,
            batch_id=batch_id,
        )

    async def _may_fold(self, bank_row: Transaction, entered: Transaction) -> bool:
        """May the bank's copy be folded into the entered row without asking?

        Five things, each a way the unasked merge would cost something:

        - the bank row has not been approved or reconciled. Once it has, a
          person has looked at it and kept it as a transaction of its own —
          and whatever they filed it under is theirs, which a merge that
          keeps the entered row's bookkeeping would drop;
        - it has not been folded into an entry once already and taken back
          (`has_abandoned_pair`). An entry and its merge undo as one step,
          so without this the only answer to a merge that was not wanted was
          to type the row again and have it merged again. After one undo the
          next entry is asked about, and "keep separate" is final;
        - the bank row is not a transfer leg itself. Folding one leg into
          another folds the other account's two rows together as well;
        - the merge would be accepted at all (`preview_merge` raises the
          plan's own refusal);
        - the row that stays is the entered one. Where the plan keeps the
          bank row instead (it is a split), the entry the
          person just made would vanish into it; that is a question.
        """
        if bank_row.approved or bank_row.cleared == "reconciled":
            return False
        if bank_row.transfer_id is not None:
            return False
        if await self.match_repo.has_abandoned_pair(bank_row.id):
            return False
        try:
            preview = await self.txn_service.preview_merge(
                entered.budget_id, [bank_row.id, entered.id]
            )
        except InvariantViolation:
            return False
        return preview.survivor_id == entered.id

    async def reject_match(self, match_id: uuid.UUID) -> None:
        match = await self.match_repo.get(match_id)
        if match is None:
            return
        before = snapshot("transaction_match", match)
        await self.match_repo.update_status(match_id, "rejected")
        await self._record_match_decision(match, before)

    async def _record_match_decision(
        self,
        match,
        before: dict,
        batch_id: uuid.UUID | None = None,
        *,
        source: str = "manual",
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
            source=source,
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
    service = TransactionMatchingService(
        session,
        TransactionRepository(session),
        TransactionMatchRepository(session),
        PayeeRepository(session),
        txn_service,
    )
    service.changes.actor_user_id = txn_service.changes.actor_user_id
    return service
