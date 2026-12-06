import uuid
from collections.abc import Sequence
from dataclasses import asdict
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel
from sqlalchemy import select

from igab.api.route import CommitRoute
from igab.api.v1.schemas.account import (
    AccountCreate,
    AccountResponse,
    AccountSecretsResponse,
    AccountUpdate,
)
from igab.db.models import Account, Category, Liability, LiabilityBalanceSnapshot, Transaction
from igab.dependencies import (
    AccountAccess,
    BudgetAccess,
    CurrentUser,
    SessionDep,
    get_account_repo,
    get_change_recorder,
    get_transaction_matching_service,
    get_transaction_service,
    get_undo_service,
)
from igab.domain.bank_absence import REMOVED
from igab.domain.bank_balance import (
    PERSISTENT_GAP_RUNS,
    drift_is_a_fault,
    drift_persists,
)
from igab.domain.exceptions import DuplicateError, InvariantViolation, NotFoundError, UndoConflict
from igab.repositories.account_repo import (
    AccountAttention,
    AccountRepository,
    LiabilityDisposition,
)
from igab.repositories.sync_run_repo import SyncRunRepository
from igab.services.account_hygiene import AccountHygieneService
from igab.services.account_type_service import apply_type, resolve_type
from igab.services.bank_absence_listing import open_absences
from igab.services.card_payment import ensure_payment_category
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.services.liability_service import (
    LIABILITY_CLASSIFICATION,
    ensure_for_account,
    release_for_account,
)
from igab.services.secrets import (
    SimpleFINKeyMismatch,
    SimpleFINNotConfigured,
    decrypt,
    encrypt,
    last4,
)
from igab.services.transaction_matching_service import TransactionMatchingService
from igab.services.transaction_service import TransactionService
from igab.services.undo_service import UndoService
from igab.utils.clock import today_utc

router = APIRouter(route_class=CommitRoute)

Recorder = Annotated[ChangeRecorder, Depends(get_change_recorder)]


async def _record_companion_effects(
    recorder: ChangeRecorder,
    budget_id: uuid.UUID,
    created_liability: Liability | None,
    created_category: Category | None,
) -> None:
    """The rows an account create/retype conjures on the side — the companion
    liability and the card's envelope — recorded into the caller's
    open batch so they undo with the action that caused them."""
    if created_liability is not None:
        await recorder.record(
            budget_id=budget_id,
            entity_type="liability",
            entity_id=created_liability.id,
            action="create",
            after=snapshot("liability", created_liability),
        )
    if created_category is not None:
        await recorder.record(
            budget_id=budget_id,
            entity_type="category",
            entity_id=created_category.id,
            action="create",
            after=snapshot("category", created_category),
        )


class _Served:
    """An account row plus the drift facts only a listing path can judge.

    `AccountResponse` validates from attributes and every drift field is
    required, so they are present at validation rather than patched on
    afterwards — a path that forgets them raises instead of serving a gap
    without its reason, or a standing gap as nothing. The row's own
    attributes come through untouched.
    """

    def __init__(self, account: Account, served: dict[str, object]) -> None:
        self._account = account
        self.__dict__.update(served)

    def __getattr__(self, name: str) -> object:
        return getattr(self._account, name)


async def _served_drift(
    account_repo: AccountRepository, accounts: Sequence[Account]
) -> dict[uuid.UUID, dict[str, object]]:
    """Every drift field for each account, the one way they are served.

    The gap and its account (`AccountRepository.drift_for`), the fault
    verdict (`drift_is_a_fault`) and the standing-gap advisory
    (`drift_persists`, from the gaps recent runs recorded) — gathered
    together, so a surface cannot serve the signed gap while forgetting the
    reason it exists, which is the whole difference between "the feed is
    behind" and "rows are missing". Grouped reads for the whole list.
    """
    explanations = await account_repo.drift_for(accounts)
    gaps = await SyncRunRepository(account_repo.session).recorded_gaps_for(
        [a.id for a in accounts], PERSISTENT_GAP_RUNS
    )
    served: dict[uuid.UUID, dict[str, object]] = {}
    for a in accounts:
        explanation = explanations[a.id]
        reconciled = a.last_reconciled_at is not None
        served[a.id] = {
            "bank_drift": explanation.amount if explanation else None,
            "bank_drift_reason": explanation.reason if explanation else None,
            "bank_drift_unexplained": explanation.unexplained if explanation else None,
            "bank_unposted_cleared": explanation.unposted_cleared if explanation else None,
            "bank_in_review": explanation.in_review if explanation else None,
            "bank_drift_is_fault": drift_is_a_fault(explanation, reconciled=reconciled),
            "bank_drift_persists": drift_persists(
                explanation,
                gaps[a.id],
                reconciled=reconciled,
                account_type=a.account_type,
                bank_fed=a.simplefin_account_id is not None,
            ),
        }
    return served


def _attention_fields(attention: AccountAttention) -> dict[str, object]:
    return {
        "uncategorized_count": attention.uncategorized,
        "unapproved_count": attention.unapproved,
        "pending_count": attention.pending,
        "unreconciled_count": attention.unreconciled,
    }


async def _served(
    account_repo: AccountRepository, accounts: Sequence[Account]
) -> dict[uuid.UUID, dict[str, object]]:
    """Every required computed field for each account: the drift fields and
    the attention counts, gathered in one place so no response path can serve
    one and forget the other.

    The counts are required on `AccountResponse` for the reason the drift
    fields are. They used to default to zero and were set on the list and the
    single GET only, so the row a create or a PATCH returned said "nothing
    waiting" about an account with rows waiting — harmless while the counts
    only drew a dot, and wrong the moment one of them disables a button.
    """
    drift = await _served_drift(account_repo, accounts)
    attention = await account_repo.attention_counts_for([a.id for a in accounts], today_utc())
    return {a.id: {**drift[a.id], **_attention_fields(attention[a.id])} for a in accounts}


async def _respond(account_repo: AccountRepository, account: Account) -> AccountResponse:
    """One account's response with its served fields, for the single-row paths."""
    served = await _served(account_repo, [account])
    return AccountResponse.model_validate(_Served(account, served[account.id]))


@router.get("/{budget_id}/accounts", response_model=list[AccountResponse])
async def list_accounts(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    include_closed: bool = False,
) -> list[AccountResponse]:
    accounts = await account_repo.get_all(budget_id, include_closed=include_closed)
    # Three grouped aggregates for the whole list, not three queries per
    # account: the loop cost 3N+1 round-trips, so the page got slower with
    # every account added. Same predicates, four statements.
    ids = [acc.id for acc in accounts]
    balances = await account_repo.balances_for(ids)
    cleared_balances = await account_repo.cleared_balances_for(ids)
    pending_balances = await account_repo.pending_balances_for(ids)
    served = await _served(account_repo, accounts)
    result = []
    for acc in accounts:
        balance = balances[acc.id]
        cleared = cleared_balances[acc.id]
        resp = AccountResponse.model_validate(_Served(acc, served[acc.id]))
        resp.balance = balance
        resp.cleared_balance = cleared
        resp.uncleared_balance = balance - cleared
        resp.pending_balance = pending_balances[acc.id]
        result.append(resp)
    return result


class FindingItemResponse(BaseModel):
    """One thing a finding is about. Figures travel raw; the client formats
    them — see `services.account_hygiene.FindingItem`."""

    label: str
    amount: Decimal | None = None
    month: date | None = None
    day: date | None = None
    note: str | None = None
    account_id: uuid.UUID | None = None
    transaction_id: uuid.UUID | None = None
    transaction_ids: list[uuid.UUID] = []
    action: str | None = None


class HygieneFindingResponse(BaseModel):
    kind: str
    title: str
    summary: str
    action: str
    items: list[FindingItemResponse] = []
    why: str | None = None
    account_ids: list[uuid.UUID] = []
    #: Valued Assets are not accounts; the panel routes these to /assets/{id}.
    asset_ids: list[uuid.UUID] = []
    transaction_count: int = 0


class HygieneReportResponse(BaseModel):
    findings: list[HygieneFindingResponse]
    clean: bool


@router.get("/{budget_id}/accounts/hygiene", response_model=HygieneReportResponse)
async def account_hygiene(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
) -> HygieneReportResponse:
    """Things about this budget's accounts that are probably wrong.

    Separate from `/integrity`, which reports invariant violations. Everything
    here is a judgement call — a dormant account, a suspicious type — and a
    clean integrity run has to keep meaning "the arithmetic is sound".

    Declared above `/accounts/{account_id}` is unnecessary (the prefixes
    differ) but the ordering is kept obvious anyway.
    """
    report = await AccountHygieneService(session).run(budget_id)
    return HygieneReportResponse(
        findings=[HygieneFindingResponse.model_validate(asdict(f)) for f in report.findings],
        clean=report.clean,
    )


class RepairTransfersResponse(BaseModel):
    #: Pairs linked. Each is two rows that already existed.
    linked: int
    #: Legs with more than one possible partner — left alone on purpose, for a
    #: person to answer in the register's picker.
    ambiguous: int
    #: Legs with no candidate at all: the other side was never imported.
    remaining: int


@router.post("/{budget_id}/accounts/hygiene/repair-transfers")
async def repair_transfers(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    date_tolerance_days: int = Query(0, ge=0, le=14),
) -> RepairTransfersResponse:
    """Link the unpaired transfer legs whose partner is unmistakable.

    Repairs history the fixed importer can't reach. It writes no money and
    creates no rows — only `transfer_id` on pairs that already exist — and it
    is idempotent, so a second run links nothing. Anything ambiguous is left
    for the register's picker rather than guessed at.
    """
    return RepairTransfersResponse(
        **await txn_service.repair_transfers(budget_id, date_tolerance_days=date_tolerance_days)
    )


class LinkCardPaymentsRequest(BaseModel):
    #: The pairs the person confirmed, each `[outflow_id, inflow_id]` as the
    #: finding's items carry them (`FindingItem.transaction_ids`).
    pairs: list[tuple[uuid.UUID, uuid.UUID]]


class LinkCardPaymentsResponse(BaseModel):
    linked: int
    #: Confirmed pairs that are no longer an unlinked card payment — linked
    #: elsewhere, edited, or deleted since the panel loaded. Left alone.
    skipped: int


@router.post("/{budget_id}/accounts/hygiene/link-card-payments")
async def link_card_payments(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    body: LinkCardPaymentsRequest,
) -> LinkCardPaymentsResponse:
    """Link the unlinked card payments a person confirmed, as one undo.

    Only pairs the hygiene finding still reports are linked — the list is
    recomputed here by the same method the finding reads, never taken on the
    client's word. Linking clears the category on the cash leg where there
    is one (an internal transfer is not spending): the person confirmed that,
    which is why this is attended and a sync never does it.
    """
    current = {
        (p.outflow.id, p.inflow.id): p
        for p in await AccountHygieneService(session).unlinked_card_payment_pairs(budget_id)
    }
    chosen = [current[key] for key in dict.fromkeys(body.pairs) if key in current]
    with txn_service.changes.batch():
        for p in chosen:
            await txn_service.link_legs(
                budget_id, p.outflow, p.inflow, clear_categories=p.pair.clears_categories
            )
    return LinkCardPaymentsResponse(linked=len(chosen), skipped=len(body.pairs) - len(chosen))


class RestoreDroppedHoldRequest(BaseModel):
    transaction_id: uuid.UUID


@router.post("/{budget_id}/accounts/hygiene/restore-dropped-hold")
async def restore_dropped_hold(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    undo: Annotated[UndoService, Depends(get_undo_service)],
    body: RestoreDroppedHoldRequest,
) -> dict[str, str]:
    """Bring back one pending hold a sync removed because the bank dropped it.

    Only a hold the "No longer at the bank" finding still lists — the list is
    recomputed here by the same query the finding reads, never taken on the
    client's word. The row's own delete is taken back from the run's batch
    (`UndoService.undo_row_removal`), so the category, memo and split lines
    the person gave it return as they were; then it is kept as theirs —
    unlinked and `uncleared` (`TransactionService.keep_restored_hold`) — or
    the next sync would remove it again.
    """
    listed = {
        a.entry.transaction_id: a
        for a in await open_absences(session, budget_id)
        if a.entry.action == REMOVED
    }
    absence = listed.get(body.transaction_id)
    if absence is None or absence.removal_batch_id is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="That hold is no longer listed — it may have been restored already",
        )
    try:
        await undo.undo_row_removal(budget_id, absence.removal_batch_id, body.transaction_id)
    except (NotFoundError, UndoConflict) as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    await session.refresh(absence.row)
    await txn_service.keep_restored_hold(absence.row)
    return {"transaction_id": str(body.transaction_id)}


class RepairTrackingCategoriesResponse(BaseModel):
    #: Rows whose category was removed. Zero means the budget was clean.
    stripped: int


@router.post("/{budget_id}/accounts/hygiene/repair-tracking-categories")
async def repair_tracking_categories(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> RepairTrackingCategoriesResponse:
    """Strip categories from rows on off-budget accounts.

    Those categories count nowhere — the budget's activity sums exclude
    off-budget rows — so this moves no money; it makes the register agree
    with the budget. One undoable batch; idempotent.
    """
    return RepairTrackingCategoriesResponse(
        **await txn_service.repair_tracking_categories(budget_id)
    )


@router.post(
    "/{budget_id}/accounts", response_model=AccountResponse, status_code=status.HTTP_201_CREATED
)
async def create_account(
    budget_id: BudgetAccess,
    body: AccountCreate,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Recorder,
) -> AccountResponse:
    try:
        type_row = await resolve_type(account_repo.session, budget_id, body.account_type)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e

    # One batch: the account and whatever it conjured undo as a unit.
    with recorder.batch():
        try:
            async with account_repo.session.begin_nested():
                acc = await account_repo.create(
                    budget_id=budget_id,
                    name=body.name,
                    note=body.note,
                    sort_order=body.sort_order,
                    counts_toward_emergency_fund=bool(body.counts_toward_emergency_fund),
                    **apply_type(type_row, body.on_budget, body.counts_as_savings),
                )
                if acc.counts_toward_emergency_fund:
                    await account_repo.require_emergency_fund_shape(acc.id)
        except DuplicateError as e:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
        except InvariantViolation as e:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(e)
            ) from e

        # A liability-classified account gets its companion here, not on first
        # visit to the page: every consumer downstream may assume the row exists.
        companion = await ensure_for_account(account_repo.session, acc)
        # And a card gets its envelope the same way (domain/cards.py).
        envelope = await ensure_payment_category(account_repo.session, acc)
        await _record_companion_effects(recorder, budget_id, companion, envelope)
        await recorder.record(
            budget_id=budget_id,
            entity_type="account",
            entity_id=acc.id,
            action="create",
            after=snapshot("account", acc),
        )

    resp = await _respond(account_repo, acc)
    resp.balance = await account_repo.get_balance(acc.id)
    return resp


@router.get("/accounts/{account_id}", response_model=AccountResponse)
async def get_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
) -> AccountResponse:
    try:
        acc = await account_repo.get_or_raise(account_id)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    resp = await _respond(account_repo, acc)
    balance = await account_repo.get_balance(acc.id)
    cleared = await account_repo.get_cleared_balance(acc.id)
    resp.balance = balance
    resp.cleared_balance = cleared
    resp.uncleared_balance = balance - cleared
    resp.pending_balance = await account_repo.get_pending_balance(acc.id)
    return resp


@router.patch("/accounts/{account_id}", response_model=AccountResponse)
async def update_account(
    account_id: AccountAccess,
    body: AccountUpdate,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Recorder,
) -> AccountResponse:
    # exclude_unset (not exclude_none): fields the client omitted stay
    # untouched, while an explicit null still clears the nullable ones; null on
    # any non-nullable field is dropped, not written.
    #
    # `budget_start_date` is nullable on purpose and both states mean something:
    # a date says "history before this is opening position", null says "treat
    # all of it as budgeted" — which is every account that has never been asked.
    nullable = {"note", "budget_start_date", "account_number", "routing_number"}
    changes = {
        k: v
        for k, v in body.model_dump(exclude_unset=True).items()
        if v is not None or k in nullable
    }
    # Reference numbers never reach the row in the clear, and never reach the
    # change log at all (the account snapshot lists no secret column).
    try:
        changes.update(secret_columns(changes))
    except SimpleFINNotConfigured as e:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
    session = account_repo.session
    # One batch: the edit and the companion it conjures or retires as a unit.
    with recorder.batch():
        try:
            existing = await account_repo.get_or_raise(account_id)
            before = snapshot("account", existing)
            if changes.get("account_type") is not None:
                type_row = await resolve_type(session, existing.budget_id, changes["account_type"])
                # Retyping re-derives the mirrors; on_budget and
                # counts_as_savings only change when the client asked (the type
                # defaults are creation-time hints).
                changes.update(
                    account_type_id=type_row.id,
                    account_type=type_row.key,
                    classification=type_row.classification,
                )
            # A savepoint so a refused flag leaves nothing written. Checked
            # only when this request turns the flag on: one left on from before
            # is inert (`EMERGENCY_FUND_ACCOUNT` requires the shape too), and
            # refusing to move such an account on budget would trap it.
            async with session.begin_nested():
                acc = await account_repo.update(account_id, **changes)
                if changes.get("counts_toward_emergency_fund"):
                    await account_repo.require_emergency_fund_shape(acc.id)
        except NotFoundError as e:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
        except InvariantViolation as e:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(e)
            ) from e

        # Retyping can cross the asset/liability line in either direction, and
        # the companion has to follow — an account that became a loan needs
        # one, and one that stopped being a loan should not keep drawing a
        # debt balance from a ledger that no longer represents debt.
        companion = None
        if changes.get("account_type") is not None:
            if acc.classification == LIABILITY_CLASSIFICATION:
                companion = await ensure_for_account(session, acc)
            else:
                # release soft-deletes only an untouched companion; record it
                # if it went.
                released = (
                    await session.execute(
                        select(Liability).where(
                            Liability.linked_account_id == acc.id,
                            Liability.is_deleted == False,  # noqa: E712
                        )
                    )
                ).scalar_one_or_none()
                released_before = snapshot("liability", released) if released is not None else None
                await release_for_account(session, acc)
                if released is not None and released.is_deleted:
                    await recorder.record(
                        budget_id=acc.budget_id,
                        entity_type="liability",
                        entity_id=released.id,
                        action="delete",
                        before=released_before,
                    )
        # Retyping or flipping on-budget can make an account a card; its
        # envelope must exist before the budget page next asks for it. The
        # reverse — a card that stopped being one — keeps its envelope: it may
        # hold real assignments, and money is never dropped as a side effect
        # of a retype.
        envelope = None
        if changes.get("account_type") is not None or changes.get("on_budget") is not None:
            envelope = await ensure_payment_category(session, acc)
        await _record_companion_effects(recorder, acc.budget_id, companion, envelope)
        after = snapshot("account", acc)
        if snapshots_match(after, before):  # non-empty diff — something changed
            await recorder.record(
                budget_id=acc.budget_id,
                entity_type="account",
                entity_id=acc.id,
                action="update",
                before=before,
                after=after,
            )

    # An edit can change what the drift fields judge (the type, the
    # reconciled state), so they are judged afresh rather than assumed.
    resp = await _respond(account_repo, acc)
    resp.balance = await account_repo.get_balance(acc.id)
    return resp


@router.delete("/accounts/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Recorder,
    #: What becomes of the debt this account tracked. Defaults to keeping it —
    #: deleting an account is not a statement that a mortgage was repaid, and
    #: the non-destructive branch is the one that should happen by accident.
    liability: LiabilityDisposition = Query(default="keep"),
) -> None:
    session = account_repo.session
    account = await account_repo.get(account_id)
    if account is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")

    # Everything the delete is about to touch, captured first: the ledger it
    # soft-deletes wholesale, the categories it unlinks, the companion it
    # converts or retires, and the balance-history points the conversion will
    # reconstruct (diffed by id afterwards).
    account_before = snapshot("account", account)
    txn_ids = [
        str(t)
        for t in (
            await session.execute(
                select(Transaction.id).where(
                    Transaction.account_id == account_id,
                    Transaction.is_deleted == False,  # noqa: E712
                )
            )
        ).scalars()
    ]
    linked_categories = list(
        (
            await session.execute(select(Category).where(Category.linked_account_id == account_id))
        ).scalars()
    )
    category_befores = {c.id: snapshot("category", c) for c in linked_categories}
    companion = (
        await session.execute(
            select(Liability).where(
                Liability.linked_account_id == account_id,
                Liability.is_deleted == False,  # noqa: E712
            )
        )
    ).scalar_one_or_none()
    companion_before = snapshot("liability", companion) if companion is not None else None
    prior_snapshot_ids: set[uuid.UUID] = set()
    if companion is not None:
        prior_snapshot_ids = set(
            (
                await session.execute(
                    select(LiabilityBalanceSnapshot.id).where(
                        LiabilityBalanceSnapshot.liability_id == companion.id
                    )
                )
            ).scalars()
        )

    # One batch: Cmd+Z brings back the account, its whole ledger, the
    # category links, and the companion's managed state at once.
    with recorder.batch():
        try:
            await account_repo.soft_delete(account_id, liability_disposition=liability)
        except NotFoundError as e:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e

        for cat in linked_categories:
            await recorder.record(
                budget_id=account.budget_id,
                entity_type="category",
                entity_id=cat.id,
                action="update",
                before=category_befores[cat.id],
                after=snapshot("category", cat),
            )
        backfill_ids: list[str] = []
        if companion is not None:
            if companion.is_deleted:
                await recorder.record(
                    budget_id=account.budget_id,
                    entity_type="liability",
                    entity_id=companion.id,
                    action="delete",
                    before=companion_before,
                )
            else:
                point_clauses = [LiabilityBalanceSnapshot.liability_id == companion.id]
                if prior_snapshot_ids:
                    point_clauses.append(LiabilityBalanceSnapshot.id.not_in(prior_snapshot_ids))
                backfill_ids = [
                    str(s)
                    for s in (
                        await session.execute(
                            select(LiabilityBalanceSnapshot.id).where(*point_clauses)
                        )
                    ).scalars()
                ]
                await recorder.record(
                    budget_id=account.budget_id,
                    entity_type="liability",
                    entity_id=companion.id,
                    action="update",
                    before=companion_before,
                    after=snapshot("liability", companion),
                )
        await recorder.record(
            budget_id=account.budget_id,
            entity_type="account",
            entity_id=account.id,
            action="delete",
            before={
                **account_before,
                "_transaction_ids": txn_ids,
                "_backfill_snapshot_ids": backfill_ids,
            },
        )


class ScanDuplicatesRequest(BaseModel):
    """How much of the account to look through. Both default to the narrow
    reading: the scan is for rows still in play, and every pair it queues
    holds a reconciliation back until somebody answers it."""

    #: Only transactions dated on or after this. The client sends the date —
    #: it knows what "the last 90 days" means where the person is.
    since: date | None = None
    #: Pair a reconciled row with one that is not. Two reconciled rows are
    #: never paired: the statement vouched for both, and neither may go.
    include_reconciled: bool = False


class ScanDuplicatesResponse(BaseModel):
    created: int


@router.post("/accounts/{account_id}/scan-duplicates", response_model=ScanDuplicatesResponse)
async def scan_duplicates(
    account_id: AccountAccess,
    current_user: CurrentUser,
    matching_service: Annotated[
        TransactionMatchingService, Depends(get_transaction_matching_service)
    ],
    body: ScanDuplicatesRequest | None = None,
) -> ScanDuplicatesResponse:
    scope = body or ScanDuplicatesRequest()
    created = await matching_service.scan_for_duplicates(
        account_id, since=scope.since, include_reconciled=scope.include_reconciled
    )
    return ScanDuplicatesResponse(created=created)


def secret_columns(changes: dict) -> dict:
    """Turn the plaintext reference numbers a PATCH carried into the
    encrypted columns, removing the plaintext keys from `changes` in place.
    Null clears. One place, so the stored form cannot drift from the read."""
    out: dict = {}
    if "account_number" in changes:
        raw = changes.pop("account_number")
        out["account_number_encrypted"] = encrypt(raw.strip()) if raw else None
        out["account_number_last4"] = last4(raw.strip()) if raw else None
    if "routing_number" in changes:
        raw = changes.pop("routing_number")
        out["routing_number_encrypted"] = encrypt(raw.strip()) if raw else None
    return out


@router.get("/accounts/{account_id}/secrets", response_model=AccountSecretsResponse)
async def get_account_secrets(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
) -> AccountSecretsResponse:
    """The decrypted reference numbers, on demand — never in a listing."""
    account = await account_repo.get_or_raise(account_id)
    try:
        return AccountSecretsResponse(
            account_number=(
                decrypt(account.account_number_encrypted)
                if account.account_number_encrypted
                else None
            ),
            routing_number=(
                decrypt(account.routing_number_encrypted)
                if account.routing_number_encrypted
                else None
            ),
        )
    except (SimpleFINNotConfigured, SimpleFINKeyMismatch) as e:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(e)) from e
