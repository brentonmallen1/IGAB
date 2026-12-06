from __future__ import annotations

import datetime
import uuid
from collections.abc import AsyncIterator, Collection
from contextlib import asynccontextmanager
from dataclasses import dataclass
from decimal import Decimal
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import Account, Category, Payee, Transaction
from igab.domain.account_move import MoveRequest, refusal_for_move
from igab.domain.bank_posting import Apply, FeedRecord, Review, RowState, posting_updates
from igab.domain.card_charges import is_interest_or_fee
from igab.domain.category_guess import guess_category
from igab.domain.exceptions import InvariantViolation
from igab.domain.field_changes import changed_fields
from igab.domain.merging import (
    MergedBookkeeping,
    MergeKeep,
    MergePlan,
    MergeRow,
    MergeSide,
    Refused,
    TransferOutcome,
    keep_violation,
    may_offer_merge,
    merge_bookkeeping,
    merged_cleared,
    plan_merge,
    transfer_outcome,
)
from igab.domain.projected_interest import adopts_projection
from igab.domain.reconciliation import (
    RECONCILED_LOCKED_FIELDS,
    locked_changes,
    locked_values,
    reconciled_edit_message,
)
from igab.domain.splits import require_split_balances
from igab.domain.transfers import (
    leg_may_carry_category,
    linking_breaks_category_rule,
    pair_may_carry_category,
    transfer_link_fields,
)
from igab.repositories.account_repo import AccountRepository
from igab.repositories.category_repo import CategoryRepository
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.card_payment import find_interest_envelope, is_card_account
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match, source_for
from igab.services.filing import may_be_filed_to, require_categorizable
from igab.services.ownership import require_in_budget
from igab.services.projected_interest import ProjectedInterest

if TYPE_CHECKING:
    from igab.repositories.attachment_repo import AttachmentRepository
    from igab.repositories.transaction_match_repo import TransactionMatchRepository

# Sentinel distinguishing "field not provided" from an explicit None (which
# clears nullable fields like category_id/payee_id/memo on PATCH).
UNSET = cast(Any, object())


@dataclass
class TransactionCreate:
    account_id: uuid.UUID
    date: datetime.date
    amount: Decimal
    payee_id: uuid.UUID | None = None
    payee_name: str | None = None
    category_id: uuid.UUID | None = None
    memo: str | None = None
    cleared: str = "uncleared"
    approved: bool = True
    transfer_account_id: uuid.UUID | None = None
    parent_transaction_id: uuid.UUID | None = None
    import_id: str | None = None
    import_batch_id: uuid.UUID | None = None
    import_description: str | None = None
    sync_id: str | None = None
    sync_source: str | None = None
    bank_posted_date: datetime.date | None = None
    bank_amount: Decimal | None = None
    bank_payee: str | None = None
    # Set False when an uncategorized row is the point — a reconciliation
    # adjustment must reach Ready to Assign, not inherit whatever category
    # the last adjustment happened to be filed under.
    auto_categorize: bool = True
    # AI provenance ('ai_receipt' | 'ai_nl') — set server-side only, never
    # accepted verbatim from clients.
    created_via: str | None = None
    #: The schedule this row is being entered from (see §enter_now).
    scheduled_transaction_id: uuid.UUID | None = None
    latitude: float | None = None
    longitude: float | None = None


@dataclass
class TransactionUpdate:
    #: Move the row to another account. The editor sends it on every save, so
    #: `update` drops it when it matches the row's current account — an
    #: unchanged account must not trip the move guards (domain.account_move).
    account_id: uuid.UUID | None = UNSET
    date: datetime.date | None = UNSET
    amount: Decimal | None = UNSET
    payee_id: uuid.UUID | None = UNSET
    category_id: uuid.UUID | None = UNSET
    memo: str | None = UNSET
    cleared: str | None = UNSET
    approved: bool | None = UNSET
    #: Not a column. Set: make/repoint this row into a transfer to that
    #: account (linking or creating the partner leg). Explicit None: break a
    #: linked transfer, or clear an orphan leg's transfer payee.
    transfer_account_id: uuid.UUID | None = UNSET
    #: Not a column. With transfer_account_id: link exactly this existing row
    #: as the partner (the user's pick among ambiguous candidates).
    transfer_partner_transaction_id: uuid.UUID | None = UNSET
    #: Not a column. Create the far leg even though candidates exist.
    transfer_create_partner: bool = UNSET
    latitude: float | None = UNSET
    longitude: float | None = UNSET


@dataclass
class SplitSpec:
    """One line of a split — everything else (account, date, cleared,
    approved) is inherited from the parent transaction. `id` names an
    existing line to update in place; None means a new line."""

    amount: Decimal
    category_id: uuid.UUID | None = None
    payee_id: uuid.UUID | None = None
    payee_name: str | None = None
    memo: str | None = None
    id: uuid.UUID | None = None


@dataclass
class _Relink:
    """The transfer link a merge's survivor ends up with, decided before
    anything is written: the row it links to, which of the two legs lose
    their category to the transfer rule, and the account its payee names."""

    partner: Any
    clear: list[uuid.UUID]
    names: Account


@dataclass
class _PairWrite:
    """One pair of rows becoming one, decided and not yet written: the row
    that stays, the row that goes, what the one that stays is written with,
    and whether it takes the other's split lines in."""

    survivor: Any
    deleted: Any
    updates: dict[str, Any]
    adopting: bool


@dataclass
class _PreparedMerge:
    """A merge, decided and not yet written (`_prepare_merge`)."""

    plan: MergePlan
    rows: dict[uuid.UUID, Any]
    #: The pair the person asked to merge.
    pair: _PairWrite
    bookkeeping: MergedBookkeeping
    #: The other account's pair, when the two rows were both transfer legs:
    #: their partners are the same duplicate seen from the other side, and
    #: are merged in the same change. Named, where it was a four-item tuple
    #: unpacked by position into the write.
    far: _PairWrite | None
    #: The survivor's new transfer link, when the merge rewrites it.
    relink: _Relink | None


@dataclass
class MergePreview:
    """The row a merge would leave, and what was a choice — see
    `TransactionService.preview_merge`."""

    survivor_id: uuid.UUID
    deleted_id: uuid.UUID
    date: datetime.date
    amount: Decimal
    #: The survivor's amount when the bank's posted amount replaces it.
    replaced_amount: Decimal | None
    #: None with a `payee_name` when the merge would create the transfer
    #: payee: a preview writes nothing, so there is no id to give yet.
    payee_id: uuid.UUID | None
    payee_name: str | None
    category_id: uuid.UUID | None
    memo: str | None
    cleared: str
    is_split: bool
    #: The split lines the merged row carries; empty when it is not a split.
    lines: list[Any]
    has_bank_record: bool
    import_description: str | None
    bank_posted_date: datetime.date | None
    #: What becomes of a transfer (`domain.merging.transfer_outcome`).
    transfer: TransferOutcome | None
    bookkeeping: MergedBookkeeping


# Fields that may never be set to NULL via PATCH
_REQUIRED_FIELDS = ("date", "amount", "cleared", "approved", "account_id")


def origin_of(data: TransactionCreate) -> str:
    """Where a new row comes from, when the caller did not say (the AI paths
    say 'ai_receipt' / 'ai_nl' themselves). See Transaction.created_via."""
    if data.sync_source:
        return "sync"
    if data.scheduled_transaction_id is not None:
        return "scheduled"
    if data.import_batch_id is not None or data.import_id:
        return "import"
    return "manual"


def build_transaction_service(session: AsyncSession) -> TransactionService:
    """A fully wired TransactionService over one session.

    The one place the constructor is called with every repository. Five
    call sites used to wire it by hand, and the scheduler's two left out the
    attachment and match repositories — so a merge made by the hourly sync
    silently skipped reassigning receipts and cancelling stale review matches.
    """
    from igab.repositories.attachment_repo import AttachmentRepository
    from igab.repositories.transaction_match_repo import TransactionMatchRepository

    return TransactionService(
        session,
        TransactionRepository(session),
        AccountRepository(session),
        CategoryRepository(session),
        PayeeRepository(session),
        attachment_repo=AttachmentRepository(session),
        match_repo=TransactionMatchRepository(session),
    )


# Cleared values reserved for system flows (reconciliation, bank sync)
_SYSTEM_CLEARED_VALUES = ("reconciled", "pending")


class TransactionService:
    def __init__(
        self,
        session: AsyncSession,
        transaction_repo: TransactionRepository,
        account_repo: AccountRepository,
        category_repo: CategoryRepository,
        payee_repo: PayeeRepository,
        attachment_repo: AttachmentRepository | None = None,
        match_repo: TransactionMatchRepository | None = None,
    ) -> None:
        self.session = session
        self.transaction_repo = transaction_repo
        self.account_repo = account_repo
        self.category_repo = category_repo
        self.payee_repo = payee_repo
        self.attachment_repo = attachment_repo
        self.match_repo = match_repo
        self.changes = ChangeRecorder(session)
        #: Settles a loan's projected interest after each write, in its batch.
        self.projected_interest = ProjectedInterest(session, self.changes)
        #: (account, date) of every row recorded since the outermost
        #: `_mutation` opened, before and after the change — what
        #: `_settle_touched` re-plans projected interest for.
        self._touched: set[tuple[uuid.UUID | str, datetime.date | str]] = set()
        self._mutation_depth = 0

    @asynccontextmanager
    async def _mutation(self) -> AsyncIterator[uuid.UUID]:
        """One public write: an undo batch, then — once the OUTERMOST write
        finishes — the projected interest it moved, settled inside the same
        batch.

        A payment entered, moved, re-dated or deleted changes what its loan's
        month should carry (`services/projected_interest.py`), and the app's
        answer has to undo with the person's act: ⌘Z of a payment takes its
        interest row too, and a sync run's undo takes back the replacements
        the run caused. Nested writes (a split's parent and its lines, a
        transfer's two legs) settle once, at the end of the outer one, so a
        half-written split is never planned from.

        A write that fails settles nothing: the transaction is rolling back,
        and what it touched goes with it.
        """
        with self.changes.batch() as batch_id:
            assert batch_id is not None  # an open batch always has its id
            self._mutation_depth += 1
            try:
                yield batch_id
            except BaseException:
                self._mutation_depth -= 1
                if self._mutation_depth == 0:
                    self._touched.clear()
                raise
            self._mutation_depth -= 1
            if self._mutation_depth == 0:
                await self._settle_touched()

    async def _settle_touched(self) -> None:
        touched, self._touched = self._touched, set()
        if touched:
            await self.projected_interest.settle(touched)

    def _touch(self, txn: Transaction, before: dict | None) -> None:
        """Note where a recorded row sat before and after the change (the
        `before` side as its snapshot spells it; `settle` reads either)."""
        self._touched.add((txn.account_id, txn.date))
        if before is not None and before.get("account_id") and before.get("date"):
            self._touched.add((before["account_id"], before["date"]))

    async def _record_txn(
        self,
        txn: Transaction,
        action: str,
        *,
        before: dict | None = None,
        source: str = "manual",
        refresh: bool = True,
    ) -> None:
        """Record a change with the transaction's final (post-flush) state, so
        undo's changed-since checks compare against what the DB will return."""
        if refresh:
            await self.transaction_repo.refresh(txn)
        after = None if action == "delete" else snapshot("transaction", txn)
        # A PATCH that changes nothing is not a user-visible event.
        if action == "update" and before is not None and after is not None:
            if not snapshots_match(after, before):
                return
        self._touch(txn, before)
        await self.changes.record(
            budget_id=txn.budget_id,
            entity_type="transaction",
            entity_id=txn.id,
            action=action,
            before=before,
            after=after,
            source=source,
        )

    async def guess_category_for(
        self, budget_id: uuid.UUID, payee_id: uuid.UUID, amount: Decimal
    ) -> uuid.UUID | None:
        """The category a new row for this payee and amount would be given.

        One code path for two askers: `_create` files with it, and the
        editors' guess endpoint shows it before Save — so what the screen
        pre-fills is what Save would have done.

        1. The payee's best rule over its history (domain/category_guess.py),
           which may itself answer None: a payee no rule serves is left blank.
        2. Only for a payee with no history, its stored default — and only if
           a new row may be filed there (`MAY_BE_FILED_TO`): a default
           pointing at a card's envelope, a tracked debt or an archived or
           deleted envelope would file a row somewhere the create guard
           refuses. A blank from step 1 is a decision the default must not
           overrule.

        At most two queries: the history, and the default only when the
        history is empty.
        """
        history = await self.transaction_repo.recent_categorized_for_payee(budget_id, payee_id)
        if history:
            return guess_category(history, amount)
        return await self.payee_repo.filable_default_category(budget_id, payee_id)

    async def _interest_or_fee_envelope(
        self, budget_id: uuid.UUID, account: Account, data: TransactionCreate
    ) -> uuid.UUID | None:
        """The last auto-filing fallback: card interest and fees.

        A new outflow on a card whose payee or bank description names interest
        or an issuer's fee (`domain.card_charges`) goes to the budget's
        Interest & fees envelope — found by key, so a renamed one still
        catches it. Asked of `may_be_filed_to` like a payee default, so an
        archived envelope files nothing. The row stays unapproved as any
        auto-filed row does; the first one filed teaches payee history, which
        answers every later one before this is reached.
        """
        if data.amount >= 0:
            return None
        if not (is_interest_or_fee(data.payee_name) or is_interest_or_fee(data.import_description)):
            return None
        if not is_card_account(account):
            return None
        envelope = await find_interest_envelope(self.session, budget_id)
        if envelope is None or not await may_be_filed_to(self.session, envelope.id):
            return None
        return envelope.id

    async def create(
        self, budget_id: uuid.UUID, data: TransactionCreate, *, record: bool = True
    ) -> Transaction:
        """Write one row (or a transfer's two). A batch even for one plain
        row: the projected interest a loan payment calls for is written in
        the same batch, so undoing the payment takes it too."""
        async with self._mutation():
            return await self._create(budget_id, data, record=record)

    async def _create(
        self, budget_id: uuid.UUID, data: TransactionCreate, *, record: bool
    ) -> Transaction:
        account = await self.account_repo.get_or_raise(data.account_id)
        if str(account.budget_id) != str(budget_id):
            raise InvariantViolation("Account does not belong to this budget")

        # Body-supplied ids bypass the route's BudgetAccess guard; reject any
        # that point at another budget's category/payee before persisting.
        await require_in_budget(self.session, Category, data.category_id, budget_id, "Category")
        await require_categorizable(self.session, data.category_id)
        await require_in_budget(self.session, Payee, data.payee_id, budget_id, "Payee")

        if data.transfer_account_id:
            return await self._create_transfer(budget_id, data, record=record)

        # A plain row is a leg with no partner — the one category rule in
        # domain/transfers.py decides it. Off-budget rows are net-worth
        # movement: a category here moved envelopes (and, via the floor,
        # Ready to Assign) with no on-budget event behind it.
        if data.category_id is not None and not leg_may_carry_category(account.on_budget):
            raise InvariantViolation(
                "Transactions on a tracking account cannot carry a category — "
                "off-budget activity is net-worth movement, not budget spending"
            )

        # Resolve or create payee
        payee = await self._resolve_payee(budget_id, data.payee_id, data.payee_name)
        payee_id = payee.id if payee else None

        # Auto-categorization: `guess_category_for`, the one answer the
        # editors are also shown before Save. Never offered to an off-budget
        # row: a synced brokerage or mortgage row would otherwise inherit
        # whatever category its payee last used on the checking side,
        # recurring every sync.
        category_id = data.category_id
        if payee and not category_id and data.auto_categorize and account.on_budget:
            category_id = await self.guess_category_for(budget_id, payee.id, data.amount)
            if not category_id:
                category_id = await self._interest_or_fee_envelope(budget_id, account, data)

        # The pair rule for a leg that has a partner by NAME but not by link.
        # Asked after auto-categorization on purpose: a payment leg whose
        # payee last carried "Groceries" would otherwise inherit it here.
        partner_on_budget = await self._partner_on_budget_via_payee(payee)
        if (
            category_id is not None
            and partner_on_budget is not None
            and not leg_may_carry_category(account.on_budget, partner_on_budget)
        ):
            if data.category_id is None:
                # Inherited, not chosen: drop it rather than refuse the row.
                category_id = None
            else:
                raise InvariantViolation(
                    "This row is one side of a transfer between two budget accounts — "
                    "a category cannot be filed to either side. Link it, or change its payee."
                )

        created_via = data.created_via or origin_of(data)
        txn = await self.transaction_repo.create(
            budget_id=budget_id,
            account_id=data.account_id,
            date=data.date,
            amount=data.amount,
            payee_id=payee_id,
            category_id=category_id,
            memo=data.memo,
            cleared=data.cleared,
            approved=data.approved,
            parent_transaction_id=data.parent_transaction_id,
            scheduled_transaction_id=data.scheduled_transaction_id,
            import_id=data.import_id,
            import_batch_id=data.import_batch_id,
            import_description=data.import_description,
            sync_id=data.sync_id,
            sync_source=data.sync_source,
            # Bank-sourced from birth: the posting rule would otherwise
            # write this on the next sync, and "writes nothing" is a promise.
            has_sync_source=data.sync_source is not None,
            bank_posted_date=data.bank_posted_date,
            bank_amount=data.bank_amount,
            bank_payee=data.bank_payee,
            created_via=created_via,
            latitude=data.latitude,
            longitude=data.longitude,
        )
        if record:
            await self._record_txn(txn, "create", source=source_for(created_via))
        return txn

    async def create_split(
        self, budget_id: uuid.UUID, header: TransactionCreate, splits: list[TransactionCreate]
    ) -> Transaction:
        """Create a split transaction: one parent + N children."""
        specs = [
            SplitSpec(
                amount=s.amount,
                category_id=s.category_id,
                payee_id=s.payee_id,
                payee_name=s.payee_name,
                memo=s.memo,
            )
            for s in splits
        ]
        require_split_balances(header.amount, [s.amount for s in specs])
        if len(specs) == 1:
            # A split of one line is a category: store the row it describes.
            [line] = specs
            header.category_id = line.category_id
            header.memo = header.memo or line.memo
            if header.payee_id is None and not header.payee_name:
                header.payee_id, header.payee_name = line.payee_id, line.payee_name
            return await self.create(budget_id, header)

        # Parent has no category (it's distributed across splits). Auto-
        # categorization in create() may have applied a payee default, so
        # force category back to NULL alongside the is_split flag.
        header.category_id = None
        # Who acted, from where the row came from — as `create` records it. A
        # receipt scan's split recorded as "manual" would be the next bare
        # ⌘Z, taking back a row the person never typed.
        source = source_for(header.created_via)
        async with self._mutation():
            parent = await self.create(budget_id, header, record=False)
            parent = await self.transaction_repo.update(parent.id, is_split=True, category_id=None)
            # Recorded after the is_split flip so the snapshot holds final state.
            await self._record_txn(parent, "create", refresh=False, source=source)
            await self._apply_split_legs(budget_id, parent, specs, existing=[], source=source)
        await self.transaction_repo.refresh(parent)
        return parent

    async def convert_to_split(
        self, budget_id: uuid.UUID, transaction_id: uuid.UUID, splits: list[SplitSpec]
    ) -> Transaction:
        """Split an existing transaction in place: the row becomes the parent.

        Unlike create-replacement-and-delete, this preserves the transaction's
        identity — attachments, AI-job links, import/sync ids, and provenance
        all stay put. Receipts made this mandatory: the image is attached to
        the row being split. A reconciled row may be split: its amount does
        not move (the lines must sum to it) and the lines lock with it.
        """
        txn = await self.transaction_repo.get_or_raise(transaction_id)
        if str(txn.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")
        if txn.is_split:
            raise InvariantViolation("Transaction is already split")
        if txn.parent_transaction_id is not None:
            raise InvariantViolation("Cannot split a split child")
        if txn.transfer_id is not None:
            raise InvariantViolation("Cannot split a transfer")

        if len(splits) == 1:
            async with self._mutation():
                await self._collapse(budget_id, txn, splits[0], existing=[])
            await self.transaction_repo.refresh(txn)
            return txn

        before = snapshot("transaction", txn)
        # One batch: undoing it deletes the lines and restores the parent's
        # pre-split category and is_split flag. Lines first — they validate
        # (sum, categories) before anything is written — then the flip.
        async with self._mutation():
            await self._apply_split_legs(budget_id, txn, splits, existing=[])
            await self.transaction_repo.update(txn.id, is_split=True, category_id=None)
            await self._record_txn(txn, "update", before=before)
        await self.transaction_repo.refresh(txn)
        return txn

    async def replace_splits(
        self,
        budget_id: uuid.UUID,
        parent_id: uuid.UUID,
        splits: list[SplitSpec],
        total: Decimal | None = None,
    ) -> list[Transaction]:
        """Make these the split's lines: update the ones named by id, create
        the rest, remove the missing. Without `total` the parent's amount
        does not move — the lines must still sum to it — so this is
        bookkeeping, and works on a reconciled parent too (its lines stay
        reconciled). Returns the lines.

        `total` is the split's corrected amount, for a total typed in wrong.
        It has to arrive WITH the lines: a split's amount is its lines' sum,
        so the total cannot change in a request of its own (`update` refuses
        it) without a moment where the two disagree. Here the parent moves
        and the lines are checked against where it landed, in one batch — one
        undo puts both back. A reconciled parent's amount is locked like any
        other reconciled row's.
        """
        parent = await self.transaction_repo.get_or_raise(parent_id)
        if str(parent.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")
        if not parent.is_split:
            raise InvariantViolation("Transaction is not split")
        existing = await self.transaction_repo.get_splits(parent.id)
        new_total = total if total is not None and total != parent.amount else None
        if new_total is not None:
            if parent.cleared == "reconciled":
                raise InvariantViolation(reconciled_edit_message({"amount"}))
            # Before the parent moves: a refused correction writes nothing.
            require_split_balances(new_total, [s.amount for s in splits])
        async with self._mutation():
            if new_total is not None:
                parent_before = snapshot("transaction", parent)
                parent = await self.transaction_repo.update(parent.id, amount=new_total)
                await self._record_txn(parent, "update", before=parent_before)
            if len(splits) == 1:
                # Down to one line: the split is over, and the row is filed
                # where that line was. No lines are left to return.
                await self._collapse(budget_id, parent, splits[0], existing=existing)
                return []
            lines = await self._apply_split_legs(budget_id, parent, splits, existing=existing)
        return lines

    async def _collapse(
        self,
        budget_id: uuid.UUID,
        txn: Transaction,
        line: SplitSpec,
        *,
        existing: list[Transaction],
    ) -> None:
        """A split of one line is not a split: file the row itself where the
        line says, and remove whatever lines it had (receipts move up to the
        row, as for any removed line). The row keeps its own memo and payee
        and takes the line's only where it has none. Records every step, so
        one undo brings the lines back; callers own the batch.
        """
        require_split_balances(txn.amount, [line.amount])
        await self._check_legs(budget_id, txn, [line], {c.id for c in existing})
        before = snapshot("transaction", txn)
        await self._remove_lines(txn, existing)
        changes: dict[str, Any] = {"is_split": False, "category_id": line.category_id}
        if not txn.memo and line.memo:
            changes["memo"] = line.memo
        if txn.payee_id is None and (line.payee_id is not None or line.payee_name):
            payee = await self._resolve_payee(budget_id, line.payee_id, line.payee_name)
            changes["payee_id"] = payee.id if payee else None
        updated = await self.transaction_repo.update(txn.id, **changes)
        await self._record_txn(updated, "update", before=before)

    async def _check_legs(
        self,
        budget_id: uuid.UUID,
        parent: Transaction,
        specs: list[SplitSpec],
        existing_ids: set[uuid.UUID],
    ) -> None:
        """Refuse lines this parent cannot carry: a category on a tracking
        account, a line id from some other transaction (the route guards only
        the parent), a category from another budget or one nothing files to.
        """
        # Children share the parent's account, and line updates write through
        # the repo (not service.update) — so the category rule is checked
        # once here for the whole split.
        if any(spec.category_id is not None for spec in specs):
            parent_account = await self.account_repo.get_or_raise(parent.account_id)
            if not leg_may_carry_category(parent_account.on_budget):
                raise InvariantViolation(
                    "Transactions on a tracking account cannot carry a category — "
                    "off-budget activity is net-worth movement, not budget spending"
                )
        for spec in specs:
            if spec.id is not None and spec.id not in existing_ids:
                raise InvariantViolation("Split line does not belong to this transaction")
            await require_in_budget(self.session, Category, spec.category_id, budget_id, "Category")
            await require_categorizable(self.session, spec.category_id)

    async def _remove_lines(self, parent: Transaction, lines: list[Transaction]) -> None:
        """Remove split lines, moving their attachments to the parent and
        remembering them so undo puts them back."""
        for child in lines:
            child_before = snapshot("transaction", child)
            if self.attachment_repo is not None:
                child_before["_attachment_ids"] = [
                    str(a.id) for a in await self.attachment_repo.get_for_transaction(child.id)
                ]
                await self.attachment_repo.reassign(child.id, parent.id)
            await self.transaction_repo.soft_delete(child.id)
            await self._record_txn(child, "delete", before=child_before, refresh=False)

    async def _apply_split_legs(
        self,
        budget_id: uuid.UUID,
        parent: Transaction,
        specs: list[SplitSpec],
        *,
        existing: list[Transaction],
        source: str = "manual",
    ) -> list[Transaction]:
        """The one place a split's lines are written.

        Lines mirror the parent's date, cleared state and approval — account
        balances (parent rows) and category activity (leaf rows) have to
        agree on when money moved — and they must sum to the parent's amount
        exactly (domain.splits). A spec naming an id updates that line; an
        id from some other transaction is refused (the route guards only the
        parent); a line not named is removed, its attachments moved to the
        parent and remembered so undo puts them back. Lines list oldest first;
        lines written in one request share a created_at and order by id.
        Three creation-time copies of the mirror rule used to exist; this is
        the one. Records every step, as `source` (who acted); callers own the
        batch.
        """
        require_split_balances(parent.amount, [s.amount for s in specs])
        existing_by_id = {child.id: child for child in existing}
        await self._check_legs(budget_id, parent, specs, set(existing_by_id))

        kept: list[Transaction] = []
        for spec in specs:
            if spec.id is not None:
                child = existing_by_id[spec.id]
                child_before = snapshot("transaction", child)
                changes: dict[str, Any] = {
                    "amount": spec.amount,
                    "category_id": spec.category_id,
                    "memo": spec.memo,
                }
                if spec.payee_id is not None or spec.payee_name:
                    payee = await self._resolve_payee(budget_id, spec.payee_id, spec.payee_name)
                    changes["payee_id"] = payee.id if payee else None
                updated = await self.transaction_repo.update(child.id, **changes)
                await self._record_txn(updated, "update", before=child_before, source=source)
                kept.append(updated)
            else:
                child = await self.create(
                    budget_id,
                    TransactionCreate(
                        account_id=parent.account_id,
                        date=parent.date,
                        amount=spec.amount,
                        category_id=spec.category_id,
                        payee_id=spec.payee_id,
                        payee_name=spec.payee_name,
                        memo=spec.memo,
                        cleared=parent.cleared,
                        approved=parent.approved,
                        parent_transaction_id=parent.id,
                        created_via=parent.created_via,
                    ),
                    record=False,
                )
                await self._record_txn(child, "create", source=source)
                kept.append(child)

        kept_ids = {child.id for child in kept}
        await self._remove_lines(parent, [c for c in existing if c.id not in kept_ids])
        return kept

    async def update(
        self, budget_id: uuid.UUID, transaction_id: uuid.UUID, data: TransactionUpdate
    ) -> Transaction:
        txn = await self.transaction_repo.get_or_raise(transaction_id)
        if str(txn.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")

        changes = {k: v for k, v in vars(data).items() if v is not UNSET}
        # Not columns — pulled out before the generic column update. Handled
        # as their own recorded steps inside the same undo batch below.
        transfer_requested = "transfer_account_id" in changes
        transfer_account_id: uuid.UUID | None = changes.pop("transfer_account_id", None)
        partner_pick: uuid.UUID | None = changes.pop("transfer_partner_transaction_id", None)
        create_partner: bool = bool(changes.pop("transfer_create_partner", False))
        # An unchanged account is not a move. The editor PATCHes every field it
        # shows, so a row that never left its account still arrives carrying
        # one — and a bank-synced row would be refused on every memo edit.
        # (Same reasoning as the reconciled block below, which drops locked
        # fields whose value did not actually change.)
        if "account_id" in changes and str(changes["account_id"]) == str(txn.account_id):
            del changes["account_id"]
        moving_account = "account_id" in changes
        for field in _REQUIRED_FIELDS:
            if field in changes and changes[field] is None:
                raise InvariantViolation(f"{field} cannot be empty")

        # Reconciled: the money is locked, the bookkeeping is not (see
        # domain.reconciliation). Unchanged locked values are dropped rather
        # than refused — the editor sends every field it shows — so they
        # cannot trip the transfer or split-propagation rules below either.
        if txn.cleared == "reconciled":
            locked = locked_changes(locked_values(txn), changes)
            if locked:
                raise InvariantViolation(reconciled_edit_message(locked))
            for field in RECONCILED_LOCKED_FIELDS & changes.keys():
                del changes[field]

        if transfer_requested:
            if txn.is_split or txn.parent_transaction_id is not None:
                raise InvariantViolation(
                    "A split (or one of its lines) cannot be linked as a transfer"
                )
            # Compare, don't test membership: the editor PATCHes every field
            # it shows, so an unchanged amount rides along with the link on
            # every conversion. Refusing on presence refused every one of
            # them — the toggle could not be turned on at all. Same reasoning
            # as the account_id drop above and the reconciled check below.
            money_moved = changed_fields(
                {"amount": txn.amount, "date": txn.date}, changes, ("amount", "date")
            )
            for field in {"amount", "date"} - money_moved:
                changes.pop(field, None)
            if money_moved:
                raise InvariantViolation(
                    "Change the transfer link and money fields in separate edits"
                )

        # Body-supplied category/payee ids bypass BudgetAccess; a re-point to
        # another budget's object must be rejected (also covers bulk-categorize).
        await require_in_budget(
            self.session, Category, changes.get("category_id"), budget_id, "Category"
        )
        await require_categorizable(self.session, changes.get("category_id"))
        await require_in_budget(self.session, Payee, changes.get("payee_id"), budget_id, "Payee")
        if changes.get("cleared") in _SYSTEM_CLEARED_VALUES:
            raise InvariantViolation(
                "Reconciled and pending statuses are set by reconciliation and bank sync"
            )

        # Split children: money-moving fields live on the parent so that
        # account balances (parent rows) and category activity (leaf rows)
        # can never disagree. Category/payee/memo remain child-editable.
        if txn.parent_transaction_id is not None:
            locked = {"amount", "date", "cleared", "approved"} & changes.keys()
            if locked:
                raise InvariantViolation(
                    "Edit the split's parent transaction to change " + ", ".join(sorted(locked))
                )

        # Split parents: amount is the children's sum; category lives on children.
        if txn.is_split:
            if "amount" in changes:
                raise InvariantViolation(
                    "Change the split line amounts instead; the total is their sum"
                )
            if changes.get("category_id") is not None:
                raise InvariantViolation("A split transaction's categories live on its lines")

        # The account the row ENDS in — the category rules below judge the
        # edit's result, never its starting point, now that a row can move.
        resulting_account_id = changes.get("account_id", txn.account_id)
        resulting_category_id = (
            changes["category_id"] if "category_id" in changes else txn.category_id
        )

        # Plain rows: same rule as create — a category may not land on an
        # off-budget account (bulk-categorize funnels through here too).
        # Asked when either half of the pair moved: filing a row into a
        # category and moving a filed row to a tracking account are the same
        # illegal end state reached from two directions.
        if (
            resulting_category_id is not None
            and ("category_id" in changes or moving_account or "payee_id" in changes)
            and not txn.transfer_id
        ):
            own_account = await self.account_repo.get_or_raise(resulting_account_id)
            # An unpaired transfer leg is not a plain row: its payee names the
            # other account, and the pair rule applies to it just as it would
            # were the link in place. Asked when the payee changes too — giving
            # a categorized row a transfer payee is the same end state.
            resulting_payee_id = changes.get("payee_id", txn.payee_id)
            payee_of_row = (
                await self.session.get(Payee, resulting_payee_id)
                if resulting_payee_id is not None
                else None
            )
            partner_on_budget = await self._partner_on_budget_via_payee(payee_of_row)
            if partner_on_budget is not None and not leg_may_carry_category(
                own_account.on_budget, partner_on_budget
            ):
                raise InvariantViolation(
                    "This row is one side of a transfer between two budget accounts — "
                    "a category cannot be filed to either side. Link it, or change its payee."
                )
            if not leg_may_carry_category(own_account.on_budget):
                raise InvariantViolation(
                    "Transactions on a tracking account cannot carry a category — "
                    "off-budget activity is net-worth movement, not budget spending"
                )

        # Transfers: guard the pair as a unit.
        partner: Transaction | None = None
        if txn.transfer_id:
            partner = await self.transaction_repo.get(txn.transfer_id)
            if "payee_id" in changes:
                # The payee of a linked leg IS its destination; changing it
                # alone would make the name and the link disagree.
                raise InvariantViolation(
                    "This is a linked transfer — its payee is its destination. "
                    "Change the transfer's account, or break the transfer first."
                )
            if changes.get("category_id") is not None and not transfer_requested:
                own_account = await self.account_repo.get_or_raise(resulting_account_id)
                partner_account = (
                    await self.account_repo.get(partner.account_id) if partner is not None else None
                )
                # A missing partner reads as on-budget: refuse rather than
                # categorize half a link whose other side cannot be checked.
                partner_on_budget = partner_account.on_budget if partner_account else True
                if not leg_may_carry_category(own_account.on_budget, partner_on_budget):
                    raise InvariantViolation(
                        "Transfers can only be categorized on the on-budget side "
                        "of an off-budget transfer"
                    )
            if ("amount" in changes or "date" in changes) and partner is not None:
                if partner.cleared == "reconciled":
                    raise InvariantViolation(
                        "The other side of this transfer is reconciled; unreconcile it first"
                    )
            if "amount" in changes:
                new_amount = Decimal(changes["amount"])
                if (new_amount >= 0) != (txn.amount >= 0):
                    raise InvariantViolation(
                        "Changing a transfer's direction isn't supported; "
                        "delete it and create a new transfer"
                    )

        # Moving the row to another account. Guarded here, after the pair is
        # loaded, because two of the refusals are about the transfer.
        move_partner_payee_id: uuid.UUID | None = None
        if moving_account:
            await require_in_budget(
                self.session, Account, resulting_account_id, budget_id, "Account"
            )
            target_account = await self.account_repo.get_or_raise(resulting_account_id)
            refusal = refusal_for_move(
                MoveRequest(
                    target_account_id=target_account.id,
                    target_is_closed=bool(target_account.is_closed),
                    is_split_child=txn.parent_transaction_id is not None,
                    is_bank_synced=txn.sync_id is not None,
                    counterpart_account_id=partner.account_id if partner is not None else None,
                    retargeting_transfer=transfer_requested,
                )
            )
            if refusal:
                raise InvariantViolation(refusal)
            if partner is not None:
                # Each leg's payee names the OTHER account, so moving this leg
                # renames the partner's payee. Leaving it behind is how a
                # transfer comes to say it went somewhere it did not.
                move_partner_payee_id = (
                    await self._get_transfer_payee(budget_id, target_account)
                ).id

        transfer_plan: dict[str, Any] | None = None
        if transfer_requested:
            transfer_plan = await self._plan_transfer_edit(
                budget_id,
                txn,
                target_account_id=transfer_account_id,
                partner_pick=partner_pick,
                create_partner=create_partner,
                # The category this row will END UP with — the on/off-budget
                # rule has to judge the edit's result, not its starting point.
                category_id=changes["category_id"] if "category_id" in changes else txn.category_id,
            )

        # Editing a projected interest row's money or bank state makes it the
        # person's own row: the app stops managing it, and a lender row the
        # person typed over the projection is never retired out from under
        # them. Compared, not tested for presence (the editor sends every
        # field it shows). A memo edit leaves it a projection.
        if txn.projected_interest_month is not None and adopts_projection(
            {
                "amount": txn.amount,
                "date": txn.date,
                "cleared": txn.cleared,
                "account_id": txn.account_id,
            },
            changes,
        ):
            changes["projected_interest_month"] = None

        before_self = snapshot("transaction", txn)
        async with self._mutation():
            if transfer_plan is not None:
                # Merges the row's own transfer_id/payee_id into `changes`, so
                # the pair moves in one recorded step per row and one undo.
                changes.update(await self._apply_transfer_edit(budget_id, txn, transfer_plan))

            # Keep the transfer pair zero-sum and date-aligned.
            if partner is not None and transfer_plan is None:
                partner_changes: dict[str, Any] = {}
                if "amount" in changes:
                    partner_changes["amount"] = -changes["amount"]
                if "date" in changes:
                    partner_changes["date"] = changes["date"]
                if move_partner_payee_id is not None:
                    partner_changes["payee_id"] = move_partner_payee_id
                if partner_changes:
                    partner_before = snapshot("transaction", partner)
                    updated_partner = await self.transaction_repo.update(
                        partner.id, **partner_changes
                    )
                    await self._record_txn(updated_partner, "update", before=partner_before)

            # Propagate parent date/cleared/account to children (mirror
            # invariant). A split's lines carry their parent's account, so a
            # parent that moved and lines that did not would put the account
            # balance (parent rows) and the category activity (leaf rows) in
            # two different accounts.
            if txn.is_split and ({"date", "cleared", "account_id"} & changes.keys()):
                child_changes = {
                    k: changes[k] for k in ("date", "cleared", "account_id") if k in changes
                }
                await self._mirror_children(txn.id, **child_changes)

            updated = await self.transaction_repo.update(transaction_id, **changes)
            await self._record_txn(updated, "update", before=before_self)
        return updated

    async def delete(
        self, budget_id: uuid.UUID, transaction_id: uuid.UUID, *, source: str = "manual"
    ) -> uuid.UUID:
        """Soft-delete a transaction (plus transfer partner and split
        children). Returns the change-log batch id so callers can offer undo.
        `source` is who is acting — "system" when the bank sync sweeps a
        pending row the feed dropped."""
        txn = await self.transaction_repo.get_or_raise(transaction_id)
        if str(txn.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")
        if txn.cleared == "reconciled":
            raise InvariantViolation("Cannot delete a reconciled transaction")
        if txn.parent_transaction_id is not None:
            raise InvariantViolation(
                "Delete the split's parent transaction (or edit its lines) instead"
            )

        async with self._mutation() as batch_id:
            # Soft delete transfer partner too — unless it's reconciled.
            if txn.transfer_id:
                partner = await self.transaction_repo.get(txn.transfer_id)
                if partner is not None:
                    if partner.cleared == "reconciled":
                        raise InvariantViolation(
                            "The other side of this transfer is reconciled; unreconcile it first"
                        )
                    partner_before = snapshot("transaction", partner)
                    await self.transaction_repo.soft_delete(partner.id)
                    await self._record_txn(
                        partner, "delete", before=partner_before, source=source, refresh=False
                    )

            # Soft delete any splits (children mirror the parent's cleared state,
            # so a non-reconciled parent implies non-reconciled children).
            splits = await self.transaction_repo.get_splits(transaction_id)
            for split in splits:
                split_before = snapshot("transaction", split)
                await self.transaction_repo.soft_delete(split.id)
                await self._record_txn(
                    split, "delete", before=split_before, source=source, refresh=False
                )

            if self.match_repo is not None:
                await self.match_repo.cancel_pending_for_transaction(transaction_id)

            txn_before = snapshot("transaction", txn)
            if source != "manual" and txn.sync_id is not None:
                # The sync removing its own row is not a person's decision
                # about that bank record. Give the id up so the row is not a
                # tombstone (transaction_repo.was_deleted_by_user); the
                # snapshot above still carries it for undo.
                await self.transaction_repo.update(transaction_id, sync_id=None)
            await self.transaction_repo.soft_delete(transaction_id)
            await self._record_txn(txn, "delete", before=txn_before, source=source, refresh=False)
        return batch_id

    async def unreconcile(self, budget_id: uuid.UUID, transaction_id: uuid.UUID) -> Transaction:
        """Unlock a reconciled transaction back to cleared (explicit user action)."""
        txn = await self.transaction_repo.get_or_raise(transaction_id)
        if str(txn.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")
        if txn.cleared != "reconciled":
            raise InvariantViolation("Transaction is not reconciled")

        with self.changes.batch():
            if txn.is_split:
                await self._mirror_children(txn.id, cleared="cleared")
            before = snapshot("transaction", txn)
            updated = await self.transaction_repo.update(transaction_id, cleared="cleared")
            await self._record_txn(updated, "update", before=before)
        return updated

    async def _mirror_children(
        self, parent_id: uuid.UUID, *, source: str = "manual", **fields: Any
    ) -> None:
        """Write `fields` onto every live split line of a parent, recorded.

        Children must always share their parent's date and cleared state —
        account balances (parent rows) and category activity (leaf rows) have
        to agree on when money moved. This is the only place that mirror is
        written; three copies of it once existed and one of them (the bank
        sync's) cleared a parent while leaving its lines pending.
        """
        for child in await self.transaction_repo.get_splits(parent_id):
            child_before = snapshot("transaction", child)
            updated_child = await self.transaction_repo.update(child.id, **fields)
            await self._record_txn(updated_child, "update", before=child_before, source=source)

    async def apply_bank_posting(
        self,
        txn: Transaction,
        feed: FeedRecord,
        *,
        confirmed: bool,
        source: str = "system",
    ) -> Apply | Review:
        """The bank feed has a record for this row: apply what the posting
        rule says (domain.bank_posting) and record it.

        The only writer of bank-driven changes. Both sync paths — a row found
        by its bank id and a row found by amount and date — come through
        here, as does an accepted amount-change review (`confirmed=True`,
        via `merge`), and a CSV import confirming a row it matched. A sync
        therefore never rewrites a row unrecorded, and a split parent's lines
        always follow its cleared state.

        `source` is who acted, for the change log: the sync is `system`; a
        CSV import is the person's own act (`import`), so the clearing it
        does sits in the import's batch and ⌘Z takes it back with the rows.
        """
        outcome = posting_updates(RowState.from_transaction(txn), feed, confirmed=confirmed)
        if isinstance(outcome, Review) or not outcome.updates:
            return outcome
        before = snapshot("transaction", txn)
        async with self._mutation():
            updated = await self.transaction_repo.update(txn.id, **outcome.updates)
            await self._record_txn(updated, "update", before=before, source=source)
            # The mirror invariant, same as an edit's: lines follow their
            # parent's date and cleared state. A posting can move both.
            mirrored = {k: outcome.updates[k] for k in ("date", "cleared") if k in outcome.updates}
            if mirrored and txn.is_split:
                await self._mirror_children(txn.id, source=source, **mirrored)
        return outcome

    async def release_bank_link(self, txn: Transaction) -> None:
        """The bank record this row was linked to moved on — the bank posted
        a different amount, or re-identified the record. The row goes back to
        unlinked and matchable; its bank provenance stays as a trace."""
        if txn.sync_id is None:
            return
        before = snapshot("transaction", txn)
        updated = await self.transaction_repo.update(txn.id, sync_id=None)
        await self._record_txn(updated, "update", before=before, source="system")

    async def keep_restored_hold(self, txn: Transaction) -> Transaction:
        """A pending hold the sync removed, brought back by the person: it is
        their row now, `uncleared` and unlinked.

        Left `pending` with the hold's id, the next sync would find the same
        id missing and remove it again; and `pending` is in no balance, which
        is not what someone restoring a charge means. Unlinked, a posting for
        it can still claim it — same amount on the candidate ladder, or a
        review when the amount moved. Recorded as the person's own edit, so
        ⌘Z takes it back like any other.
        """
        before = snapshot("transaction", txn)
        async with self._mutation():
            if txn.is_split:
                await self._mirror_children(txn.id, cleared="uncleared")
            updated = await self.transaction_repo.update(txn.id, sync_id=None, cleared="uncleared")
            await self._record_txn(updated, "update", before=before)
        return updated

    async def approve(self, transaction_id: uuid.UUID, budget_id: uuid.UUID | None = None):
        txn = await self.transaction_repo.get_or_raise(transaction_id)
        if budget_id is not None and str(txn.budget_id) != str(budget_id):
            raise InvariantViolation("Transaction does not belong to this budget")
        before = snapshot("transaction", txn)
        updated = await self.transaction_repo.update(transaction_id, approved=True)
        if not before["approved"]:
            await self._record_txn(updated, "approve", before=before)
        return updated

    async def _create_transfer(
        self, budget_id: uuid.UUID, data: TransactionCreate, *, record: bool = True
    ) -> Transaction:
        if data.transfer_account_id is None:
            raise ValueError("transfer_account_id is required for transfer transactions")
        to_account = await self.account_repo.get_or_raise(data.transfer_account_id)
        if str(to_account.budget_id) != str(budget_id):
            raise InvariantViolation("Transfer account does not belong to this budget")
        from_account = await self.account_repo.get_or_raise(data.account_id)

        # YNAB "spending transfer" rule — the one implementation lives in
        # domain/transfers.py; this call site only decides the message and
        # which leg receives the category.
        category_id = data.category_id
        if category_id is not None and not pair_may_carry_category(
            from_account.on_budget, to_account.on_budget
        ):
            raise InvariantViolation(
                "Only transfers between an on-budget and an off-budget account can be categorized"
            )
        source_category = (
            category_id
            if leg_may_carry_category(from_account.on_budget, to_account.on_budget)
            else None
        )
        dest_category = (
            category_id
            if leg_may_carry_category(to_account.on_budget, from_account.on_budget)
            else None
        )

        # Source: outflow from from-account
        from_payee = await self._get_transfer_payee(budget_id, to_account)
        created_via = data.created_via or origin_of(data)
        source = await self.transaction_repo.create(
            budget_id=budget_id,
            account_id=data.account_id,
            date=data.date,
            amount=-abs(data.amount),
            payee_id=from_payee.id,
            category_id=source_category,
            memo=data.memo,
            cleared=data.cleared,
            approved=data.approved,
            created_via=created_via,
            scheduled_transaction_id=data.scheduled_transaction_id,
        )

        # Destination: inflow into to-account
        to_payee = await self._get_transfer_payee(budget_id, from_account)
        dest = await self.transaction_repo.create(
            budget_id=budget_id,
            account_id=data.transfer_account_id,
            date=data.date,
            amount=abs(data.amount),
            payee_id=to_payee.id,
            category_id=dest_category,
            memo=data.memo,
            cleared="uncleared",
            approved=data.approved,
            transfer_id=source.id,
            created_via=created_via,
            scheduled_transaction_id=data.scheduled_transaction_id,
        )

        # Link source → dest
        await self.transaction_repo.update(source.id, transfer_id=dest.id)
        await self.transaction_repo.refresh(source)
        if record:
            # Recorded after linking so both snapshots carry their transfer_id;
            # one batch, so the pair is undone together.
            with self.changes.batch():
                await self._record_txn(source, "create", refresh=False)
                await self._record_txn(dest, "create")
        return source

    async def repair_tracking_categories(self, budget_id: uuid.UUID) -> dict[str, int]:
        """Strip the category from rows on off-budget accounts.

        Such rows predate the write-side rule (an import, a sync
        auto-categorize, an account flipped off budget after the fact). The
        activity sums already exclude them, so this moves no money — it makes
        the register stop claiming spending the budget never counted. Each
        strip is change-logged in one batch, so undo restores all of them.
        Idempotent: a second run finds nothing.

        Returns {stripped}.
        """
        rows = await self.transaction_repo.list_categorized_tracking_rows(budget_id)
        stripped = 0
        with self.changes.batch():
            for row in rows:
                before = snapshot("transaction", row)
                updated = await self.transaction_repo.update(row.id, category_id=None)
                await self._record_txn(updated, "update", before=before)
                stripped += 1
        return {"stripped": stripped}

    async def link_legs(
        self,
        budget_id: uuid.UUID,
        outflow: Transaction,
        inflow: Transaction,
        *,
        clear_categories: Collection[uuid.UUID] = (),
    ) -> None:
        """Join two existing rows as one transfer, writing both sides.

        The unattended counterpart of the editor's `link` action: same field
        set (`transfer_link_fields`), same transfer-payee convention, so a pair
        linked by a sync is indistinguishable from one linked by hand.

        `clear_categories` names the legs whose category must go, decided by
        `domain/transfers.pair_legs` — an internal on↔on movement is not
        spending, so a category on either leg would count moving money as
        money spent. The caller has already established that each of those
        categories was a guess, not a person's choice.

        Change-logged like any other write, so the whole pairing is undoable.
        """
        accounts = {
            leg.id: await self.account_repo.get_or_raise(leg.account_id)
            for leg in (outflow, inflow)
        }
        out_payee = await self._get_transfer_payee(budget_id, accounts[inflow.id])
        in_payee = await self._get_transfer_payee(budget_id, accounts[outflow.id])
        out_fields, in_fields = transfer_link_fields(
            out_payee.id, in_payee.id, own_id=outflow.id, partner_id=inflow.id
        )
        to_clear = set(clear_categories)
        async with self._mutation():
            for leg, fields in ((outflow, out_fields), (inflow, in_fields)):
                before = snapshot("transaction", leg)
                if leg.id in to_clear:
                    fields = {**fields, "category_id": None}
                updated = await self.transaction_repo.update(leg.id, **fields)
                await self._record_txn(updated, "update", before=before)

    async def repair_transfers(
        self, budget_id: uuid.UUID, *, date_tolerance_days: int = 0
    ) -> dict[str, int]:
        """Link the transfer legs already in the budget whose partner is plain.

        Fixing the importer only helps the next import; a budget already
        carrying a thousand orphan legs needs the pass. Idempotent: it links
        only rows that are unlinked now, so running it twice links nothing the
        second time.

        Deliberately conservative — it writes no money and creates no rows.
        Linking changes only `transfer_id`, so amounts, categories and
        reconciled state are untouched and even a reconciled leg is safe to
        pair. Where more than one row could be the partner it links NOTHING
        and reports the cluster as ambiguous: the register's picker is where a
        person answers that, and a wrong guess here is a wrong number in a
        report nobody would think to question.

        Returns {linked, ambiguous, remaining} — pairs made, legs left for a
        person to decide, and legs with no candidate at all.
        """
        legs = await self.transaction_repo.list_unpaired_transfer_legs(budget_id)
        on_budget = {
            a.id: a.on_budget
            for a in await self.account_repo.get_all(budget_id, include_closed=True)
        }
        # (leg id, partner account) → the payee's target. Both directions of a
        # pair appear in this list, so each pair is seen twice; `claimed`
        # keeps the second sighting from re-linking or double-counting it.
        claimed: set[uuid.UUID] = set()
        # Every row in a cluster the pass refuses to resolve. The whole cluster
        # goes off limits, not just the leg that noticed: with one row in
        # checking and two candidates in savings, each of THOSE sees only one
        # candidate, so a per-leg rule would cheerfully link one of them from
        # the other side — the arbitrary guess this exists to avoid.
        contested: set[uuid.UUID] = set()
        linked = 0

        async with self._mutation():
            for leg in legs:
                if leg.id in claimed or leg.id in contested:
                    continue
                target_id = leg.counterpart_account_id
                if target_id is None:
                    continue
                candidates = [
                    c
                    for c in await self.transaction_repo.find_transfer_candidates(
                        account_id=target_id,
                        amount=-leg.amount,
                        counterpart_account_id=leg.account_id,
                        on_date=leg.date,
                        date_tolerance_days=date_tolerance_days,
                    )
                    if c.id != leg.id and c.id not in claimed and c.id not in contested
                ]
                if not candidates:
                    continue
                if len(candidates) > 1:
                    contested.add(leg.id)
                    contested.update(c.id for c in candidates)
                    continue

                partner = candidates[0]
                # Ambiguity is a property of the CLUSTER, but it is only
                # visible from the crowded side, and which side is visited
                # first is not decided here: `list_unpaired_transfer_legs`
                # orders by (date, created_at), and every row an import wrote
                # in one transaction shares both — `func.now()` is the
                # transaction's start time — so Postgres may return them in
                # any order.
                #
                # With one leg in checking and two identical candidates in
                # savings, reaching the checking leg first contests all three;
                # reaching a savings leg first sees exactly one candidate and
                # links an arbitrary half of the pair. That is the guess this
                # whole pass exists to refuse, and it turned up as a CI flake
                # rather than as a wrong number, which is the lucky version.
                #
                # So the rule is mutual: a pair is linked only when each side
                # is the other's only candidate. Order cannot change that.
                partner_options = [
                    c
                    for c in await self.transaction_repo.find_transfer_candidates(
                        account_id=leg.account_id,
                        amount=-partner.amount,
                        counterpart_account_id=partner.account_id,
                        on_date=partner.date,
                        date_tolerance_days=date_tolerance_days,
                    )
                    if c.id != partner.id and c.id not in claimed and c.id not in contested
                ]
                if len(partner_options) > 1:
                    contested.add(leg.id)
                    contested.add(partner.id)
                    contested.update(c.id for c in partner_options)
                    continue
                # The auto-pass must not create what the manual paths refuse:
                # a category anywhere but the on-budget side of an on↔off pair
                # (domain/transfers.py). Such a pair stays in `remaining`; the
                # manual repair path explains why when the user resolves it
                # there. Found in review: without this, the pass linked a
                # categorized on↔on pair with zero validation.
                leg_on = on_budget.get(leg.account_id)
                partner_on = on_budget.get(partner.account_id)
                if (
                    leg_on is None
                    or partner_on is None
                    or linking_breaks_category_rule(
                        leg.category_id is not None,
                        leg_on,
                        partner.category_id is not None,
                        partner_on,
                    )
                ):
                    continue
                leg_before = snapshot("transaction", leg)
                partner_before = snapshot("transaction", partner)
                updated_leg = await self.transaction_repo.update(leg.id, transfer_id=partner.id)
                updated_partner = await self.transaction_repo.update(partner.id, transfer_id=leg.id)
                await self._record_txn(updated_leg, "update", before=leg_before)
                await self._record_txn(updated_partner, "update", before=partner_before)
                claimed.update({leg.id, partner.id})
                linked += 1

        # Counted over the legs the hygiene panel counts, so the three numbers
        # account for exactly the rows it reported: every leg is linked,
        # contested, or left with no candidate at all.
        leg_ids = {leg.id for leg in legs}
        return {
            "linked": linked,
            "ambiguous": len(contested & leg_ids),
            "remaining": len(leg_ids - claimed - contested),
        }

    async def _plan_transfer_edit(
        self,
        budget_id: uuid.UUID,
        txn: Transaction,
        *,
        target_account_id: uuid.UUID | None,
        partner_pick: uuid.UUID | None,
        create_partner: bool,
        category_id: uuid.UUID | None,
    ) -> dict[str, Any]:
        """Resolve a `transfer_account_id` edit into a concrete plan, or raise.

        Every check lives here, before anything is written: an edit that
        cannot be carried out must not leave one leg of a pair changed.

        Actions: `retarget` (move a linked partner to another account),
        `link` (adopt an existing row as the partner), `create` (write the far
        leg), `break` (unlink a pair, both rows kept), `unmark` (drop an
        orphan leg's transfer payee), `none`.
        """
        current_partner = (
            await self.transaction_repo.get(txn.transfer_id) if txn.transfer_id else None
        )

        if target_account_id is None:
            if current_partner is not None:
                if current_partner.cleared == "reconciled":
                    raise InvariantViolation(
                        "The other side of this transfer is reconciled; unreconcile it first"
                    )
                # Both rows stay — breaking a link must never silently delete
                # money. They keep their transfer payees, so they read as
                # unpaired legs (`is:unpaired`) and can be relinked.
                return {"action": "break", "partner": current_partner}
            payee = await self.payee_repo.get(txn.payee_id) if txn.payee_id else None
            if payee is not None and payee.transfer_account_id is not None:
                return {"action": "unmark"}
            return {"action": "none"}

        target = await self.account_repo.get_or_raise(target_account_id)
        if str(target.budget_id) != str(budget_id):
            raise InvariantViolation("Transfer account does not belong to this budget")
        if target.id == txn.account_id:
            raise InvariantViolation("A transfer needs two different accounts")

        own_account = await self.account_repo.get_or_raise(txn.account_id)
        # Same rule as create — domain/transfers.py — asked leg-wise here,
        # because the category being edited sits on THIS row.
        if category_id is not None and not leg_may_carry_category(
            own_account.on_budget, target.on_budget
        ):
            raise InvariantViolation(
                "Transfers can only be categorized on the on-budget side of an off-budget transfer"
            )

        if current_partner is not None:
            if current_partner.account_id == target.id:
                return {"action": "none"}
            if current_partner.cleared == "reconciled":
                raise InvariantViolation(
                    "The other side of this transfer is reconciled; unreconcile it first"
                )
            return {"action": "retarget", "partner": current_partner, "target": target}

        if partner_pick is not None:
            chosen = await self.transaction_repo.get(partner_pick)
            if chosen is None or str(chosen.budget_id) != str(budget_id):
                raise InvariantViolation("The chosen transfer partner was not found")
            if chosen.id == txn.id:
                raise InvariantViolation("A transaction cannot be its own transfer partner")
            if chosen.account_id != target.id:
                raise InvariantViolation("The chosen partner is not in that account")
            if chosen.transfer_id is not None:
                raise InvariantViolation("The chosen partner is already part of a transfer")
            if chosen.is_split or chosen.parent_transaction_id is not None:
                raise InvariantViolation("A split cannot be a transfer partner")
            if chosen.amount != -txn.amount:
                # Linking rows of different sizes would claim two different
                # amounts are the same movement of money.
                raise InvariantViolation(
                    "The chosen partner's amount is not the opposite of this one"
                )
            return {"action": "link", "partner": chosen, "target": target}

        # High-confidence shape: an unlinked, opposite, same-date row in the
        # target whose own transfer payee points back here.
        matched = await self.transaction_repo.find_transfer_candidates(
            account_id=target.id,
            amount=-txn.amount,
            counterpart_account_id=txn.account_id,
            on_date=txn.date,
        )
        if len(matched) == 1:
            return {"action": "link", "partner": matched[0], "target": target}
        if len(matched) > 1 and not create_partner:
            raise InvariantViolation(
                f"{len(matched)} transactions in {target.name} could be the other side "
                "of this transfer — choose which one to link"
            )

        if not create_partner:
            # Nothing points back, but a plain row (a bank-imported far leg
            # whose payee is "Online Transfer") may still BE the other side.
            # Creating alongside it would double-count the money, so ask.
            plain = [
                c
                for c in await self.transaction_repo.find_transfer_candidates(
                    account_id=target.id, amount=-txn.amount, on_date=txn.date
                )
                if c.id != txn.id
            ]
            if plain:
                raise InvariantViolation(
                    f"{len(plain)} transaction{'s' if len(plain) > 1 else ''} in "
                    f"{target.name} could be the other side of this transfer — "
                    "choose one, or confirm you want a new one written"
                )
        return {"action": "create", "target": target}

    async def _apply_transfer_edit(
        self, budget_id: uuid.UUID, txn: Transaction, plan: dict[str, Any]
    ) -> dict[str, Any]:
        """Carry out a plan from `_plan_transfer_edit`; caller is in a batch.

        Returns the edited row's own field changes for the caller to merge
        into its single update — the partner's are written here.
        """
        action = plan["action"]
        if action == "none":
            return {}
        if action == "unmark":
            return {"payee_id": None}

        partner: Transaction | None = plan.get("partner")
        if action == "break":
            assert partner is not None
            partner_before = snapshot("transaction", partner)
            unlinked = await self.transaction_repo.update(partner.id, transfer_id=None)
            await self._record_txn(unlinked, "update", before=partner_before)
            return {"transfer_id": None}

        target: Account = plan["target"]
        own_account = await self.account_repo.get_or_raise(txn.account_id)
        # Each leg's payee names the OTHER account — that is what a transfer
        # payee means, and what the register renders.
        own_payee = await self._get_transfer_payee(budget_id, target)
        partner_payee = await self._get_transfer_payee(budget_id, own_account)

        if action == "retarget":
            assert partner is not None
            partner_before = snapshot("transaction", partner)
            moved = await self.transaction_repo.update(
                partner.id, account_id=target.id, payee_id=partner_payee.id
            )
            await self._record_txn(moved, "update", before=partner_before)
            return {"payee_id": own_payee.id}

        if action == "link":
            assert partner is not None
            own_fields, partner_fields = transfer_link_fields(
                own_payee.id, partner_payee.id, own_id=txn.id, partner_id=partner.id
            )
            partner_before = snapshot("transaction", partner)
            linked = await self.transaction_repo.update(partner.id, **partner_fields)
            await self._record_txn(linked, "update", before=partner_before)
            return own_fields

        # create: the far leg never existed (a skipped account at import).
        # Uncleared, because nothing has confirmed it at the bank. No
        # category: the plan rejects any pair where this row's category
        # doesn't belong on this side.
        created = await self.transaction_repo.create(
            budget_id=budget_id,
            account_id=target.id,
            date=txn.date,
            amount=-txn.amount,
            payee_id=partner_payee.id,
            memo=txn.memo,
            cleared="uncleared",
            approved=txn.approved,
            transfer_id=txn.id,
            created_via=txn.created_via or "manual",
            scheduled_transaction_id=txn.scheduled_transaction_id,
        )
        await self._record_txn(created, "create")
        return {"payee_id": own_payee.id, "transfer_id": created.id}

    async def _get_transfer_payee(self, budget_id: uuid.UUID, account: Account):
        """The "Transfer : <account>" payee, with transfer_account_id set.

        Naming it alone is not enough: `transfer_account_id` is what still
        identifies a row as transfer-shaped after its partner link is gone, and
        it is what keeps transfer payees out of payee pickers and AI
        suggestions.
        """
        return await self.payee_repo.find_or_create_transfer(budget_id, account.id, account.name)

    async def merge(
        self,
        budget_id: uuid.UUID,
        transaction_ids: list[uuid.UUID],
        survivor_id: uuid.UUID | None = None,
        keep: MergeKeep | None = None,
        *,
        source: str = "manual",
    ) -> Transaction:
        """Merge two rows that are the same real-world transaction.

        The one merge: the user's explicit merge and the bank-sync review
        queue's accept both come here. Who survives, and what becomes of a
        transfer the loser was part of, is domain.merging's plan; what a
        bank-sourced loser contributes is the bank-posting rule's (its posted
        amount replaces the survivor's — this is the accepted amount-change
        review — with the prior amount kept in `entered_amount`; its posted
        date, amount and payee string arrive as provenance; an uncleared
        survivor clears). Everything else is additive: the survivor keeps what
        it has and takes what it lacks — memo, category, payee, approval, the
        loser's attachments, its import and bank identity. A merge determines
        which value wins, never which one is lost.

        `keep` is the person's say over that: where the two rows both have a
        date, payee, category or memo and they differ, which one the merged
        row reads (`domain.merging.merge_bookkeeping`). Unpicked, the
        survivor's.

        A transfer leg that loses takes its transfer with it. A survivor that
        was not a leg becomes one, linked to the loser's partner through
        `link_legs`. A survivor that was a leg already means the other account
        holds a duplicate pair too, and that pair is merged by the same rules
        in the same change: two transfers for one payment become one.

        Each loser is soft-deleted before its survivor is written so the
        partial unique index on (account_id, sync_id) never sees two live
        rows. Recorded as one batch, so undo restores every row and link and
        moves exactly the losers' attachments back.

        `source` is who merged them, as the change log files it: a person
        (the default — the explicit merge, an accepted review), or `system`
        for a merge the app made by itself inside a sync or a nightly run,
        which a bare ⌘Z must not reach (`UNDO_KEY_SOURCES`).
        """
        prepared = await self._prepare_merge(budget_id, transaction_ids, survivor_id, keep)
        survivor = prepared.pair.survivor

        async with self._mutation():
            await self._write_merge(prepared.pair, source=source)
            if prepared.far is not None:
                await self._write_merge(prepared.far, source=source)
            if prepared.relink is not None:
                await self._relink_merged_leg(budget_id, survivor, prepared.relink)
                await self.transaction_repo.refresh(survivor)
        return survivor

    async def preview_merge(
        self,
        budget_id: uuid.UUID,
        transaction_ids: list[uuid.UUID],
        survivor_id: uuid.UUID | None = None,
        keep: MergeKeep | None = None,
    ) -> MergePreview:
        """What `merge` would leave behind for these arguments, without
        writing: the merged row as it would read, the lines it would carry,
        and which fields were a choice.

        Built from `_prepare_merge`, the same preparation `merge` writes
        from, so the dialog cannot show one thing and the merge do another —
        and a merge that would be refused is refused here, in the same
        words. The two dialogs that show a merge each used to compose its
        result on the client; one of them showed a split's category as
        simply gone.
        """
        prepared = await self._prepare_merge(budget_id, transaction_ids, survivor_id, keep)
        pair, plan = prepared.pair, prepared.plan
        survivor, deleted, updates = pair.survivor, pair.deleted, pair.updates

        def after(field: str) -> Any:
            return updates[field] if field in updates else getattr(survivor, field)

        is_split = bool(after("is_split"))
        lines: list[Transaction] = []
        if is_split:
            owner = survivor if survivor.is_split else deleted
            lines = await self.transaction_repo.get_splits(owner.id)
        amount = after("amount")
        payee_id, category_id = after("payee_id"), after("category_id")
        payee_name: str | None = None
        relink = prepared.relink
        if relink is not None:
            # The link is written after the merge and has the last word on
            # both: the leg's payee names the other account, and a category
            # the transfer rule forbids goes. A preview built without it
            # showed the payee and category the merge then replaced.
            payee_name = PayeeRepository.transfer_payee_name(relink.names.name)
            existing = await self.payee_repo.find_transfer(budget_id, relink.names.name)
            payee_id = existing.id if existing is not None else None
            if survivor.id in relink.clear:
                category_id = None
        elif payee_id is not None:
            payee = await self.payee_repo.get(payee_id)
            payee_name = payee.name if payee is not None else None
        return MergePreview(
            survivor_id=survivor.id,
            deleted_id=deleted.id,
            date=after("date"),
            amount=amount,
            replaced_amount=survivor.amount if amount != survivor.amount else None,
            payee_id=payee_id,
            payee_name=payee_name,
            category_id=category_id,
            memo=after("memo"),
            cleared=after("cleared"),
            is_split=is_split,
            lines=lines,
            has_bank_record=bool(
                after("sync_id") or after("sync_source") or after("has_sync_source")
            ),
            import_description=after("import_description"),
            bank_posted_date=after("bank_posted_date"),
            transfer=transfer_outcome(plan),
            bookkeeping=prepared.bookkeeping,
        )

    async def _prepare_merge(
        self,
        budget_id: uuid.UUID,
        transaction_ids: list[uuid.UUID],
        survivor_id: uuid.UUID | None,
        keep: MergeKeep | None,
    ) -> _PreparedMerge:
        """Everything a merge decides, before anything is written: the plan,
        the rows it touches and what each survivor is written with. Raises
        the refusal; reads only. `merge` carries it out, `preview_merge`
        describes it."""
        if len(transaction_ids) != 2:
            raise InvariantViolation("Exactly 2 transactions are required for a merge")

        txn1 = await self.transaction_repo.get_or_raise(transaction_ids[0])
        txn2 = await self.transaction_repo.get_or_raise(transaction_ids[1])
        for txn in (txn1, txn2):
            if str(txn.budget_id) != str(budget_id):
                raise InvariantViolation("All transactions must belong to this budget")
        if keep is not None:
            violation = keep_violation(keep, txn1.id, txn2.id)
            if violation is not None:
                raise InvariantViolation(violation)

        rows: dict[uuid.UUID, Transaction] = {txn1.id: txn1, txn2.id: txn2}
        partner_rows = await self._transfer_partners(txn1, txn2)
        for partner in partner_rows.values():
            rows.setdefault(partner.id, partner)
        partners = {pid: MergeSide.from_transaction(p) for pid, p in partner_rows.items()}

        side1, side2 = MergeSide.from_transaction(txn1), MergeSide.from_transaction(txn2)
        plan = plan_merge(side1, side2, survivor_id, partners)
        if isinstance(plan, Refused):
            raise InvariantViolation(plan.reason)

        survivor, deleted = rows[plan.survivor.id], rows[plan.deleted.id]
        updates, adopting, bookkeeping = self._merge_updates(plan, survivor, deleted, keep)
        if plan.adopted_partner is not None:
            # The survivor becomes the leg, so its amount is the transfer's;
            # anything else would leave the pair not summing to zero. A
            # reconciled survivor's amount is locked, so the bank-posting rule
            # alone would let this through.
            transfer_amount = -rows[plan.adopted_partner.id].amount
            if updates.get("amount", survivor.amount) != transfer_amount:
                raise InvariantViolation(
                    f"The transfer is {abs(transfer_amount):.2f}, but this transaction is "
                    f"{abs(survivor.amount):.2f}; only matching amounts can be merged"
                )
        far: _PairWrite | None = None
        if plan.partner_merge is not None:
            far_survivor = rows[plan.partner_merge.survivor.id]
            far_deleted = rows[plan.partner_merge.deleted.id]
            # The other account's pair is not the one on screen: no picks.
            far_updates, far_adopting, _ = self._merge_updates(
                plan.partner_merge, far_survivor, far_deleted, None
            )
            far = _PairWrite(far_survivor, far_deleted, far_updates, far_adopting)
        relink: _Relink | None = None
        new_partner = plan.survivor_partner
        if plan.relinks and new_partner is not None:
            relink = await self._plan_relink(
                survivor,
                rows[new_partner.id],
                survivor_category=updates.get("category_id", survivor.category_id),
            )
        return _PreparedMerge(
            plan=plan,
            rows=rows,
            pair=_PairWrite(survivor, deleted, updates, adopting),
            bookkeeping=bookkeeping,
            far=far,
            relink=relink,
        )

    async def _transfer_partners(self, *txns: Transaction) -> dict[uuid.UUID, Transaction]:
        """The live other side of each transfer leg among `txns`, by id —
        what `plan_merge` needs to say what becomes of a leg's transfer."""
        found: dict[uuid.UUID, Transaction] = {}
        for txn in txns:
            if txn.transfer_id is None:
                continue
            partner = await self.transaction_repo.get(txn.transfer_id)
            if partner is not None and not partner.is_deleted:
                found[partner.id] = partner
        return found

    async def may_merge(self, txn1: Transaction, txn2: Transaction) -> bool:
        """Would `merge` accept this pair, with no survivor asked for?

        The plan itself (`domain.merging.may_offer_merge`), with the partners
        `merge` would load — so whoever proposes a pair (the duplicate scan)
        cannot propose one the merge then refuses. Reads only.
        """
        partner_rows = await self._transfer_partners(txn1, txn2)
        return may_offer_merge(
            MergeSide.from_transaction(txn1),
            MergeSide.from_transaction(txn2),
            {pid: MergeSide.from_transaction(p) for pid, p in partner_rows.items()},
        )

    def _merge_updates(
        self,
        plan: MergePlan,
        survivor: Transaction,
        deleted: Transaction,
        keep: MergeKeep | None,
    ) -> tuple[dict[str, Any], bool, MergedBookkeeping]:
        """What the survivor of one merged pair is written with, whether it
        takes in the loser's split lines, and the bookkeeping that was
        decided (for the preview to say which fields were a choice). Raises
        when the amounts cannot be reconciled; writes nothing."""
        survivor_side, deleted_side = plan.survivor, plan.deleted
        updates: dict[str, Any] = {}
        if deleted_side.bank_sourced:
            outcome = posting_updates(
                RowState.from_transaction(survivor),
                FeedRecord.from_transaction(deleted),
                confirmed=True,
            )
            if isinstance(outcome, Review):
                raise InvariantViolation(outcome.reason)
            updates.update(outcome.updates)
        elif survivor.amount != deleted.amount:
            # Neither side speaks for the bank, so nothing arbitrates the
            # difference — and merging would silently change the account
            # balance by it.
            raise InvariantViolation("Only transactions with identical amounts can be merged")

        # A split losing to a reconciled plain row: the survivor takes the
        # lines and becomes the split (the plan has refused every survivor
        # that could not). The lines must add up to the amount the statement
        # vouched for — that amount cannot move.
        adopting = deleted.is_split
        if adopting and updates.get("amount", survivor.amount) != deleted.amount:
            raise InvariantViolation(
                f"The split's lines add up to {abs(deleted.amount):.2f}, but the reconciled "
                f"transaction is {abs(survivor.amount):.2f}; edit the split to match first"
            )

        # Identity and import metadata the survivor lacks.
        if not survivor.import_id and deleted.import_id:
            updates["import_id"] = deleted.import_id
        if not survivor.import_description and deleted.import_description:
            updates.setdefault("import_description", deleted.import_description)
        if not survivor.sync_id and deleted.sync_id:
            updates.setdefault("sync_id", deleted.sync_id)
        if not survivor.sync_source and deleted.sync_source:
            updates.setdefault("sync_source", deleted.sync_source)
        if deleted.has_sync_source or survivor.has_sync_source:
            updates["has_sync_source"] = True

        # Mirror case: survivor is the bank row, the deleted row is manual —
        # keep the user's date once as entered-date provenance.
        if (
            survivor_side.bank_sourced
            and not deleted_side.bank_sourced
            and survivor.entered_date is None
            and deleted.date != survivor.date
        ):
            updates["entered_date"] = deleted.date

        # Bookkeeping — date, payee, category, memo — is domain.merging's:
        # additive by default (the survivor keeps what it has and takes what
        # it lacks; two different memos are kept whole), and the person's
        # pick where the two rows disagree. Category and payee never land on
        # a transfer leg, and a split parent's categories live on its lines.
        # A survivor taking a transfer over is not a leg yet: what it takes
        # here, the link then judges by the transfer rules
        # (`_relink_merged_leg`).
        bookkeeping = merge_bookkeeping(
            MergeRow.from_transaction(survivor),
            MergeRow.from_transaction(deleted),
            keep,
            becomes_leg=plan.adopted_partner is not None,
            # The bank's posting already moved the date (a hold posting).
            date_fixed="date" in updates,
        )
        if bookkeeping.memo.value != (survivor.memo or None):
            updates["memo"] = bookkeeping.memo.value
        if adopting:
            updates["is_split"] = True
            updates["category_id"] = None
        elif bookkeeping.category_id.value != survivor.category_id:
            updates["category_id"] = bookkeeping.category_id.value
        if bookkeeping.payee_id.value != survivor.payee_id:
            updates["payee_id"] = bookkeeping.payee_id.value
        if "date" not in updates and bookkeeping.date.value != survivor.date:
            updates["date"] = bookkeeping.date.value
        if deleted.approved and not survivor.approved:
            updates["approved"] = True
        # After the bank-posting rule, which may already have cleared it.
        cleared = merged_cleared(updates.get("cleared", survivor.cleared), deleted.cleared)
        if cleared != survivor.cleared:
            updates["cleared"] = cleared
        return updates, adopting, bookkeeping

    async def _write_merge(self, pair: _PairWrite, *, source: str = "manual") -> None:
        """Carry out one merged pair; the caller holds the batch."""
        survivor, deleted, updates, adopting = (
            pair.survivor,
            pair.deleted,
            pair.updates,
            pair.adopting,
        )
        survivor_before = snapshot("transaction", survivor)
        deleted_before = snapshot("transaction", deleted)
        # Which attachments the loser is contributing — undo moves exactly
        # these back instead of guessing from the survivor's final set.
        if self.attachment_repo is not None:
            deleted_before["_attachment_ids"] = [
                str(a.id) for a in await self.attachment_repo.get_for_transaction(deleted.id)
            ]

        # Delete first so the partial unique indexes never see two live
        # rows with the same identity, then write onto the survivor.
        await self.transaction_repo.soft_delete(deleted.id)
        if updates:
            await self.transaction_repo.update(survivor.id, **updates)
        if "cleared" in updates and survivor.is_split:
            await self._mirror_children(survivor.id, cleared=updates["cleared"])

        # The deleted row's attachments belong to the surviving record now.
        if self.attachment_repo is not None:
            await self.attachment_repo.reassign(deleted.id, survivor.id)
        # Pending review matches pointing at the deleted row are moot.
        if self.match_repo is not None:
            await self.match_repo.cancel_pending_for_transaction(deleted.id)

        await self.transaction_repo.refresh(survivor)
        await self._record_txn(
            deleted, "delete", before=deleted_before, source=source, refresh=False
        )
        await self._record_txn(
            survivor, "update", before=survivor_before, source=source, refresh=False
        )
        # After the survivor's record, so undo (LIFO) hands the lines back
        # before the survivor stops being a split. Lines share their
        # parent's date and cleared state, as _mirror_children keeps them.
        if adopting:
            for line in await self.transaction_repo.get_splits(deleted.id):
                line_before = snapshot("transaction", line)
                moved = await self.transaction_repo.update(
                    line.id,
                    parent_transaction_id=survivor.id,
                    date=survivor.date,
                    cleared=survivor.cleared,
                )
                await self._record_txn(moved, "update", before=line_before, source=source)

    async def _plan_relink(
        self, survivor: Transaction, partner: Transaction, *, survivor_category: uuid.UUID | None
    ) -> _Relink:
        """Decide the link between a merge's survivor and the partner it ends
        up with. Reads only, so the preview and the merge share the answer.

        A category the transfer rule forbids on either side goes: the merge
        said this row is the transfer, and a transfer spends from an envelope
        only when it leaves the budget. `survivor_category` is the one the
        merge is about to write — the row itself has not been written yet.
        """
        own = await self.account_repo.get_or_raise(survivor.account_id)
        other = await self.account_repo.get_or_raise(partner.account_id)
        clear: list[uuid.UUID] = []
        if survivor_category is not None and not leg_may_carry_category(
            own.on_budget, other.on_budget
        ):
            clear.append(survivor.id)
        if partner.category_id is not None and not leg_may_carry_category(
            other.on_budget, own.on_budget
        ):
            clear.append(partner.id)
        return _Relink(partner=partner, clear=clear, names=other)

    async def _relink_merged_leg(
        self, budget_id: uuid.UUID, survivor: Transaction, relink: _Relink
    ) -> None:
        """Carry out `_plan_relink`, through `link_legs` — the one way two
        existing rows become a transfer, so the survivor carries the same
        payee as any other leg."""
        partner = relink.partner
        outflow, inflow = (survivor, partner) if survivor.amount < 0 else (partner, survivor)
        await self.link_legs(budget_id, outflow, inflow, clear_categories=relink.clear)

    async def _partner_on_budget_via_payee(self, payee: Payee | None) -> bool | None:
        """The on-budget flag of the account an UNPAIRED transfer leg names.

        A leg with `transfer_id` set has a partner row to ask. One without —
        a transfer payee and no link, which YNAB imports produce by the
        thousand and `break` leaves behind — used to be treated as a plain
        row, so `leg_may_carry_category(own_on_budget)` let it take a
        category on any on-budget account. On a card that row then satisfied
        BOTH `CARD_PAYMENT_FROM_CASH` (a payment, through the payee) and the
        category's card-outflow sum (spending, through the category), and the
        walk counted it twice: Set aside fell by 500 while the envelope rose
        by 500, with the checking account untouched. Ready to Assign invented
        the money and every integrity check stayed green.

        None when the payee names no account: the row really is plain.
        """
        if payee is None or payee.transfer_account_id is None:
            return None
        partner = await self.account_repo.get(payee.transfer_account_id)
        # An account that no longer exists reads as on-budget: refuse to
        # categorize half of a link whose other side cannot be checked.
        return partner.on_budget if partner is not None else True

    async def _resolve_payee(
        self, budget_id: uuid.UUID, payee_id: uuid.UUID | None, payee_name: str | None
    ) -> Payee | None:
        if payee_id:
            return await self.session.get(Payee, payee_id)
        if not payee_name:
            return None
        existing = await self.find_payee(budget_id, payee_name)
        if existing:
            return existing
        # Create new payee
        return await self.payee_repo.create(budget_id=budget_id, name=payee_name)

    async def find_payee(self, budget_id: uuid.UUID, payee_name: str) -> Payee | None:
        """The payee a name already refers to, or None — never a new one.
        The lookup half of `_resolve_payee`, for askers that must not leave
        a payee behind."""
        # Exact match first
        existing = await self.payee_repo.find_by_name(budget_id, payee_name)
        if existing:
            return existing
        # User-defined regex patterns beat fuzzy matching — they are explicit intent
        by_pattern = await self.payee_repo.find_by_pattern(budget_id, payee_name)
        if by_pattern:
            return by_pattern
        # Fuzzy match against names and mapping_samples
        return await self.payee_repo.find_best_match(budget_id, payee_name)
