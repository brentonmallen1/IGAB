import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select

from igab.api.route import CommitRoute
from igab.api.v1.params import parse_csv, parse_uuid_list
from igab.api.v1.schemas.transaction import (
    BankMatchResponse,
    BudgetTransactionListResponse,
    BulkActionResult,
    BulkApprove,
    BulkCategorize,
    BulkClearedUpdate,
    BulkDelete,
    BulkItemFailure,
    BulkPayeeDelete,
    CategoryGuessResponse,
    ConvertToSplitRequest,
    DeleteTransactionResult,
    DuplicatePayeeEntry,
    DuplicatePayeeGroup,
    MergePreviewResponse,
    MergeTransactionsRequest,
    NearbyPayeeResponse,
    PayeeCreate,
    PayeeMergeRequest,
    PayeeMergeResult,
    PayeeResponse,
    PayeeUpdate,
    PayeeWithCount,
    PendingReviewCount,
    ReplaceSplitsRequest,
    SimilarTransactionResponse,
    SplitLinesRequest,
    TransactionClassification,
    TransactionCreate,
    TransactionResponse,
    TransactionUpdate,
    TransactionUpdateResponse,
    TransactionWriteResponse,
)
from igab.db.models import Category, Payee, Transaction
from igab.dependencies import (
    AccountAccess,
    BudgetAccess,
    CurrentUser,
    PayeeAccess,
    SessionDep,
    TransactionAccess,
    get_account_repo,
    get_budget_filter_repo,
    get_change_recorder,
    get_payee_repo,
    get_tag_repo,
    get_transaction_matching_service,
    get_transaction_repo,
    get_transaction_service,
)
from igab.domain.activity_class import (
    ACTIVITY_CLASS,
    ACTIVITY_REASON,
    NecessityTier,
    apply_class_joins,
    class_label,
    explain,
    rolled_up_classes,
    split_leg_classes,
    split_reason,
)
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.repositories.account_repo import AccountRepository
from igab.repositories.budget_filter_repo import BudgetFilterRepository
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.tag_repo import TagRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.repositories.txn_filters import ListingOrder
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.services.ownership import ids_in_budget, require_in_budget
from igab.services.report_scope import resolve_category_scope
from igab.services.transaction_matching_service import (
    BankMatchOutcome,
    TransactionMatchingService,
)
from igab.services.transaction_service import (
    SplitSpec,
    TransactionService,
)
from igab.services.transaction_service import (
    TransactionCreate as SvcTxnCreate,
)
from igab.services.transaction_service import (
    TransactionUpdate as SvcTxnUpdate,
)
from igab.utils.geo import bounding_box, haversine_m

router = APIRouter(route_class=CommitRoute)


# ─── Transactions ─────────────────────────────────────────────────────────────


@router.get("/accounts/{account_id}/transactions", response_model=list[TransactionResponse])
async def list_account_transactions(
    account_id: AccountAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    limit: int = Query(100, le=5000),
    offset: int = 0,
    start_date: date | None = None,
    end_date: date | None = None,
    search: str | None = None,
    cleared: str | None = None,
    exclude_cleared: str | None = None,
    #: Everything a reconcile still has to look at: pending, uncleared, and
    #: cleared rows the bank has agreed to but the person has not signed off.
    #: One predicate, `txn_filters.NOT_RECONCILED`, so both listings agree.
    unreconciled: bool = False,
    uncategorized: bool = False,
    unapproved: bool = False,
    is_or_mode: bool = False,
    category_ids: str | None = None,
    payee_ids: str | None = None,
    amount_min: float | None = None,
    amount_max: float | None = None,
    has_attachment: bool | None = None,
    direction: Literal["inflow", "outflow"] | None = None,
    is_transfer: bool | None = None,
    unpaired_transfers: bool = False,
) -> list[TransactionResponse]:
    # The guarded parser, not a bare `uuid.UUID()`: an id-construction slip
    # here used to reach the catch-all handler as a 500.
    parsed_cat_ids = parse_uuid_list(category_ids)
    parsed_pay_ids = parse_uuid_list(payee_ids)
    txns = await txn_repo.get_for_account(
        account_id,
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
        category_ids=parsed_cat_ids,
        payee_ids=parsed_pay_ids,
        amount_min=amount_min,
        amount_max=amount_max,
        has_attachment=has_attachment,
        direction=direction,
        is_transfer=is_transfer,
        unpaired_transfers=unpaired_transfers,
    )
    return [TransactionResponse.model_validate(t) for t in txns]


@router.get("/{budget_id}/transactions", response_model=BudgetTransactionListResponse)
async def list_budget_transactions(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    filter_repo: Annotated[BudgetFilterRepository, Depends(get_budget_filter_repo)],
    tag_repo: Annotated[TagRepository, Depends(get_tag_repo)],
    start_date: date | None = None,
    end_date: date | None = None,
    #: The month a row counts in for budget math (`txn_filters.BUDGET_MONTH`),
    #: as its first day — what an envelope's Activity and a card's reserve
    #: bucket by. A late arrival dated in the import month counts in the month
    #: after, so a calendar window is not the list behind those figures.
    budget_month: date | None = None,
    search: str | None = None,
    category_ids: str | None = None,
    #: The other two ways of saying which categories — resolved by the same
    #: helper every scoped report uses, so a drill-down opened from a report
    #: scoped by tag lists the rows that report counted rather than the whole
    #: window. Without these the panel silently WIDENS: a $400 bar opening a
    #: $2,000 list.
    filter_id: uuid.UUID | None = None,
    tag_ids: str | None = None,
    payee_ids: str | None = None,
    account_ids: str | None = None,
    scope: Literal["parent", "leaf"] = "parent",
    posted_only: bool = False,
    cash_flow_only: bool = False,
    #: Comma-separated activity classes, so a report drill-down lists exactly
    #: what the chart that opened it counted.
    activity_classes: str | None = Query(None),
    #: A necessity tier the originating chart rolled up, so its drill lists
    #: the tier's rows rather than every row of the bar's categories.
    necessity_tier: NecessityTier | None = None,
    #: Only discretionary spending — the Discretionary report's own predicate
    #: (`activity_class.DISCRETIONARY_ROW`), so a line opens the rows it
    #: totals rather than every row of its categories.
    discretionary: bool = False,
    #: Only dispensable spending — the Dispensable report's own predicate
    #: (`activity_class.DISPENSABLE_ROW`), so a figure opens the rows it totals.
    dispensable: bool = False,
    #: Only the rows a plan report counts as spent (`plan_rows.PLAN_SPENT_ROW`),
    #: so a Plan vs Spent, Volatility or Anomalies figure
    #: opens the rows it totals — refunds included, as the figure nets them.
    plan_spent: bool = False,
    #: Only the card rows a spending envelope claims
    #: (`txn_filters.CARD_RESERVING_ROW`) — what a card's Set aside is
    #: reserved from and released by, the rows the card walk sums. Split legs
    #: carry the category, so this needs `scope=leaf`.
    card_reserving: bool = False,
    direction: Literal["inflow", "outflow"] | None = None,
    day_of_week: int | None = Query(None, ge=0, le=6),
    cleared: str | None = None,
    exclude_cleared: str | None = None,
    #: Everything a reconcile still has to look at: pending, uncleared, and
    #: cleared rows the bank has agreed to but the person has not signed off.
    #: One predicate, `txn_filters.NOT_RECONCILED`, so both listings agree.
    unreconciled: bool = False,
    uncategorized: bool = False,
    #: Rows with no category at all, for a report bucket defined by that
    #: absence. Not `uncategorized`, which is the register's needs-a-category
    #: rule and leaves out rows the bucket counted.
    no_category: bool = False,
    unapproved: bool = False,
    is_or_mode: bool = False,
    amount_min: float | None = None,
    amount_max: float | None = None,
    has_attachment: bool | None = None,
    is_transfer: bool | None = None,
    #: Transfer legs whose partner never arrived. Not expressible via
    #: `is_transfer`, which tests transfer_id alone — this is what the account
    #: hygiene panel links to.
    unpaired_transfers: bool = False,
    #: "ledger" is a register with a running balance: the rows that still want
    #: a person first, then pure date order. See `txn_filters.LISTING_ORDERS`.
    order: ListingOrder = "date",
    limit: int = Query(200, le=5000),
    offset: int = 0,
    #: Ask for the account's balance as of each returned row. Honoured only
    #: for a listing scoped to exactly ONE account: a running total across
    #: accounts is not a balance of anything.
    running_balance: bool = False,
) -> BudgetTransactionListResponse:
    """Budget-wide transaction listing for report drill-downs and the
    all-accounts register.

    The filter semantics mirror the report aggregates: leaf scope for
    category-keyed drills, parent scope for payee/month drills; posted_only
    and cash_flow_only reproduce the POSTED / CASH_FLOW_ROW predicates.
    cleared/uncategorized/unapproved/amount filters and order="register"
    are the register's: both registers read this listing (`account_ids`
    scopes it to one account), and `get_for_account` is a view of it.
    """
    if budget_month is not None and budget_month.day != 1:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="budget_month is a month: give its first day (YYYY-MM-01)",
        )
    if card_reserving and scope != "leaf":
        # A split parent carries no category, so on parent scope this would
        # silently drop every split charge — a list short of the figure.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="card_reserving lists the category-carrying rows: ask with scope=leaf",
        )
    # `category_scope`, not `scope`: this endpoint's `scope` is already the
    # parent/leaf row scope, and two meanings of one word in one signature is
    # how the wrong one gets passed.
    category_scope = await resolve_category_scope(
        budget_id,
        category_ids=parse_uuid_list(category_ids),
        filter_id=filter_id,
        tag_ids=parse_uuid_list(tag_ids),
        filter_repo=filter_repo,
        tag_repo=tag_repo,
    )
    txns, total_count, total_amount = await txn_repo.list_for_budget(
        budget_id,
        start_date=start_date,
        end_date=end_date,
        budget_month=budget_month,
        search=search,
        category_ids=category_scope.category_ids,
        payee_ids=parse_uuid_list(payee_ids),
        account_ids=parse_uuid_list(account_ids),
        scope=scope,
        posted_only=posted_only,
        cash_flow_only=cash_flow_only,
        activity_classes=parse_csv(activity_classes),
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
        order=order,
        limit=limit,
        offset=offset,
    )
    accounts = parse_uuid_list(account_ids)
    running: dict[str, Decimal] = {}
    if running_balance and accounts and len(accounts) == 1:
        # Keyed by row rather than accumulated by the client: the server owns
        # the order the rows are drawn in, and a running total computed in a
        # different order is nonsense that reads as arithmetic. It is a window
        # over the account's whole ledger, so it stays correct under any
        # filter — the figures simply stop differing by the row amounts, the
        # way a filtered bank statement does.
        running = {
            str(row_id): total
            for row_id, total in (
                await txn_repo.running_balances(accounts[0], [t.id for t in txns])
            ).items()
        }
    return BudgetTransactionListResponse(
        transactions=[TransactionResponse.model_validate(t) for t in txns],
        total_count=total_count,
        total_amount=total_amount,
        running_balances=running,
    )


@router.get(
    "/accounts/{account_id}/transactions/similar",
    response_model=list[SimilarTransactionResponse],
)
async def find_similar_transactions(
    account_id: AccountAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    amount: float = Query(...),
    date: date = Query(...),
    exclude_id: uuid.UUID | None = None,
) -> list[SimilarTransactionResponse]:
    txns = await txn_repo.find_similar_transactions(
        account_id,
        Decimal(str(amount)),
        date,
        exclude_id,
    )
    return [SimilarTransactionResponse.model_validate(t) for t in txns]


def _written(txn: Transaction, outcome: BankMatchOutcome | None, **extra: bool) -> dict[str, Any]:
    """A written row's response fields, with what matching did about the
    bank's copy of it — the one spelling for create and PATCH."""
    bank_match = None
    if outcome is not None:
        bank_match = BankMatchResponse(
            action=outcome.action,
            match_id=outcome.match_id,
            bank_transaction_id=outcome.bank_row_id,
            batch_id=outcome.batch_id,
        )
    return {
        **TransactionResponse.model_validate(txn).model_dump(),
        "bank_match": bank_match,
        **extra,
    }


async def _match_entered(
    matching: TransactionMatchingService, txn: Transaction
) -> tuple[Transaction, BankMatchOutcome | None]:
    """Ask whether the bank's copy of a row just written is already here, and
    hand back the row as it then stands (a merge wrote onto it).

    Called inside the batch the write was made in: ⌘Z after adding a row
    takes the row back, whatever was folded into it on the way in, and the
    bank's copy returns as it was.
    """
    outcome = await matching.match_entered(txn)
    if outcome is not None and outcome.action == "merged":
        txn = await matching.txn_repo.get_or_raise(txn.id)
    return txn, outcome


@router.post(
    "/{budget_id}/transactions",
    response_model=TransactionWriteResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_transaction(
    budget_id: BudgetAccess,
    body: TransactionCreate,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    matching: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
) -> TransactionWriteResponse:
    with txn_service.changes.batch():
        try:
            if body.splits:
                header = SvcTxnCreate(
                    account_id=body.account_id,
                    date=body.date,
                    amount=body.amount,
                    payee_id=body.payee_id,
                    payee_name=body.payee_name,
                    memo=body.memo,
                    cleared=body.cleared,
                    approved=body.approved,
                    latitude=body.latitude,
                    longitude=body.longitude,
                )
                splits = [
                    SvcTxnCreate(
                        account_id=body.account_id,
                        date=body.date,
                        amount=s.amount,
                        payee_id=s.payee_id,
                        payee_name=s.payee_name,
                        category_id=s.category_id,
                        memo=s.memo,
                    )
                    for s in body.splits
                ]
                txn = await txn_service.create_split(budget_id, header, splits)
            else:
                svc_data = SvcTxnCreate(
                    account_id=body.account_id,
                    date=body.date,
                    amount=body.amount,
                    payee_id=body.payee_id,
                    payee_name=body.payee_name,
                    category_id=body.category_id,
                    memo=body.memo,
                    cleared=body.cleared,
                    approved=body.approved,
                    transfer_account_id=body.transfer_account_id,
                    latitude=body.latitude,
                    longitude=body.longitude,
                )
                txn = await txn_service.create(budget_id, svc_data)
        except InvariantViolation as e:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e

        txn, outcome = await _match_entered(matching, txn)
    return TransactionWriteResponse(**_written(txn, outcome))


@router.get("/transactions/{transaction_id}", response_model=TransactionResponse)
async def get_transaction(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> TransactionResponse:
    try:
        txn = await txn_repo.get_or_raise(transaction_id)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    return TransactionResponse.model_validate(txn)


@router.get(
    "/transactions/{transaction_id}/classification",
    response_model=TransactionClassification,
)
async def get_transaction_classification(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    session: SessionDep,
) -> TransactionClassification:
    """Why this row counts the way it does in reports.

    Its own endpoint rather than a field on TransactionResponse: the class is
    derived from correlated subqueries over the counterpart account and the
    category's tags, which is cheap for one row and wasteful for a list of a
    thousand. It is asked for when a user opens a transaction and wonders why
    it isn't in their spending — not on every render.
    """
    row = (
        await session.execute(
            # Transaction.id is unused; the class joins chain from it.
            apply_class_joins(
                select(Transaction.id, ACTIVITY_CLASS, ACTIVITY_REASON, Transaction.is_split).where(
                    Transaction.id == transaction_id
                )
            )
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found")

    activity_class: str | None = row[1]
    reason: str = row[2]
    if row[3]:
        # A split parent's own class is a fall-through; its legs decide, by
        # the same roll-up the Timeline draws with.
        legs = (await session.execute(split_leg_classes([transaction_id]))).all()
        activity_class = rolled_up_classes(legs).get(transaction_id)
        reason = split_reason(activity_class)
    return TransactionClassification(
        activity_class=activity_class,
        label=class_label(activity_class),
        reason=reason,
        explanation=explain(reason),
    )


@router.get(
    "/transactions/{transaction_id}/transfer-candidates",
    response_model=list[TransactionResponse],
)
async def get_transfer_candidates(
    transaction_id: TransactionAccess,
    account_id: uuid.UUID,
    current_user: CurrentUser,
    budget_id: BudgetAccess,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    date_tolerance_days: int = Query(0, ge=0, le=14),
) -> list[TransactionResponse]:
    """Rows in `account_id` that could be this transaction's missing far leg.

    Feeds the "which one is it?" picker, so it is deliberately broader than
    what the save path auto-links: any live, unlinked, opposite-amount row in
    range, whether or not its payee points back here. A bank-imported far leg
    usually has an ordinary payee — that is exactly the row a user needs
    offered, and exactly the row a blind create would duplicate.
    """
    txn = await txn_repo.get_or_raise(transaction_id)
    account = await account_repo.get(account_id)
    if account is None or str(account.budget_id) != str(budget_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")
    candidates = await txn_repo.find_transfer_candidates(
        account_id=account_id,
        amount=-txn.amount,
        on_date=txn.date,
        date_tolerance_days=date_tolerance_days,
    )
    return [TransactionResponse.model_validate(c) for c in candidates if c.id != transaction_id]


@router.patch("/transactions/{transaction_id}", response_model=TransactionUpdateResponse)
async def update_transaction(
    transaction_id: TransactionAccess,
    body: TransactionUpdate,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    matching: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
    budget_id: BudgetAccess,
) -> TransactionUpdateResponse:
    recorded_before = txn_service.changes.recorded
    try:
        # Only fields the client actually sent: omitted fields stay untouched,
        # explicit nulls clear nullable fields (category/payee/memo).
        svc_data = SvcTxnUpdate(**body.model_dump(exclude_unset=True))
        prior = await txn_service.transaction_repo.get(transaction_id)
        placed_before = _placement(prior) if prior is not None else None
        with txn_service.changes.batch():
            txn = await txn_service.update(budget_id, transaction_id, svc_data)
            outcome = None
            # Only an edit that moved the row to where a bank row might be
            # waiting: the editor sends every field on every save, and
            # re-filing a category is not the moment two rows become one.
            if placed_before is not None and _placement(txn) != placed_before:
                txn, outcome = await _match_entered(matching, txn)
    except (NotFoundError, InvariantViolation) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return TransactionUpdateResponse(
        **_written(txn, outcome, changed=txn_service.changes.recorded > recorded_before)
    )


def _placement(txn: Transaction) -> tuple[uuid.UUID, date, Decimal]:
    """Where a row sits for matching: the three facts a bank row is found by."""
    return (txn.account_id, txn.date, txn.amount)


@router.post("/transactions/{transaction_id}/split", response_model=TransactionResponse)
async def convert_transaction_to_split(
    transaction_id: TransactionAccess,
    body: ConvertToSplitRequest,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    budget_id: BudgetAccess,
) -> TransactionResponse:
    """Split an existing transaction in place (row becomes the parent),
    preserving attachments, AI links, and import/sync identity."""
    try:
        txn = await txn_service.convert_to_split(budget_id, transaction_id, _split_specs(body))
    except (NotFoundError, InvariantViolation) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return TransactionResponse.model_validate(txn)


def _split_specs(body: ConvertToSplitRequest | ReplaceSplitsRequest) -> list[SplitSpec]:
    return [
        SplitSpec(
            amount=s.amount,
            category_id=s.category_id,
            payee_id=s.payee_id,
            payee_name=s.payee_name,
            memo=s.memo,
            id=s.id,
        )
        for s in body.splits
    ]


@router.get("/transactions/{transaction_id}/splits", response_model=list[TransactionResponse])
async def list_split_lines(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> list[TransactionResponse]:
    """A split's lines. The register lists parent rows only, so this is how
    a client sees — and then edits — what a split is made of."""
    return [
        TransactionResponse.model_validate(c) for c in await txn_repo.get_splits(transaction_id)
    ]


@router.post(
    "/{budget_id}/transactions/split-lines",
    response_model=dict[str, list[TransactionResponse]],
)
async def list_split_lines_for(
    budget_id: BudgetAccess,
    body: SplitLinesRequest,
    current_user: CurrentUser,
    session: SessionDep,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> dict[str, list[TransactionResponse]]:
    """Many splits' lines in one request, keyed by parent id — the register's
    "show split lines" view, which draws every split on the page at once.

    A read, sent as a POST only because the ids ride in a body (see
    `SplitLinesRequest`). The same loader as the one-split endpoint above,
    never lines rebuilt from a page. An id that is not a transaction in this
    budget answers nothing (no key), so a guessed id from another budget
    cannot read its lines. Each owned parent gets a key, with an empty list
    when it has no live lines.
    """
    owned = await ids_in_budget(session, Transaction, body.parent_ids, budget_id)
    lines = await txn_repo.get_splits_for(owned)
    return {
        str(pid): [TransactionResponse.model_validate(c) for c in lines.get(pid, [])]
        for pid in body.parent_ids
        if pid in owned
    }


@router.put("/transactions/{transaction_id}/splits", response_model=list[TransactionResponse])
async def replace_split_lines(
    transaction_id: TransactionAccess,
    body: ReplaceSplitsRequest,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    budget_id: BudgetAccess,
) -> list[TransactionResponse]:
    """Edit a split's lines in place: named lines update, unnamed create,
    missing remove. The parent's identity and receipts are untouched, and its
    amount too unless `amount` corrects it. A single line ends the split: the
    row is filed there and no lines return."""
    try:
        lines = await txn_service.replace_splits(
            budget_id, transaction_id, _split_specs(body), total=body.amount
        )
    except (NotFoundError, InvariantViolation) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return [TransactionResponse.model_validate(c) for c in lines]


@router.delete("/transactions/{transaction_id}", response_model=DeleteTransactionResult)
async def delete_transaction(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    budget_id: BudgetAccess,
) -> DeleteTransactionResult:
    try:
        batch_id = await txn_service.delete(budget_id, transaction_id)
    except (NotFoundError, InvariantViolation) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return DeleteTransactionResult(batch_id=batch_id)


async def _run_bulk(
    txn_service: TransactionService, transaction_ids: list[uuid.UUID], action
) -> BulkActionResult:
    """Apply an action per id, reporting each failure instead of swallowing it.

    Every recorded change shares one change-log batch so the whole bulk
    action undoes as a unit; the batch id is omitted when nothing succeeded.
    """
    updated: list[uuid.UUID] = []
    failed: list[BulkItemFailure] = []
    with txn_service.changes.batch() as batch_id:
        for txn_id in transaction_ids:
            try:
                await action(txn_id)
                updated.append(txn_id)
            except (NotFoundError, InvariantViolation) as e:
                failed.append(BulkItemFailure(id=txn_id, reason=str(e)))
    return BulkActionResult(updated=updated, failed=failed, batch_id=batch_id if updated else None)


@router.patch("/{budget_id}/transactions/bulk-cleared", response_model=BulkActionResult)
async def bulk_update_cleared(
    budget_id: BudgetAccess,
    body: BulkClearedUpdate,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> BulkActionResult:
    return await _run_bulk(
        txn_service,
        body.transaction_ids,
        lambda txn_id: txn_service.update(budget_id, txn_id, SvcTxnUpdate(cleared=body.cleared)),
    )


@router.patch("/{budget_id}/transactions/bulk-categorize", response_model=BulkActionResult)
async def bulk_categorize(
    budget_id: BudgetAccess,
    body: BulkCategorize,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> BulkActionResult:
    return await _run_bulk(
        txn_service,
        body.transaction_ids,
        lambda txn_id: txn_service.update(
            budget_id, txn_id, SvcTxnUpdate(category_id=body.category_id)
        ),
    )


@router.post("/{budget_id}/transactions/bulk-delete", response_model=BulkActionResult)
async def bulk_delete(
    budget_id: BudgetAccess,
    body: BulkDelete,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> BulkActionResult:
    return await _run_bulk(
        txn_service, body.transaction_ids, lambda txn_id: txn_service.delete(budget_id, txn_id)
    )


@router.post("/transactions/{transaction_id}/approve", response_model=TransactionResponse)
async def approve_transaction(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> TransactionResponse:
    try:
        txn = await txn_service.approve(transaction_id)
    except NotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    return TransactionResponse.model_validate(txn)


@router.post("/transactions/{transaction_id}/unreconcile", response_model=TransactionResponse)
async def unreconcile_transaction(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    budget_id: BudgetAccess,
) -> TransactionResponse:
    try:
        txn = await txn_service.unreconcile(budget_id, transaction_id)
    except (NotFoundError, InvariantViolation) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return TransactionResponse.model_validate(txn)


@router.patch("/{budget_id}/transactions/bulk-approve", response_model=BulkActionResult)
async def bulk_approve(
    budget_id: BudgetAccess,
    body: BulkApprove,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> BulkActionResult:
    return await _run_bulk(
        txn_service, body.transaction_ids, lambda txn_id: txn_service.approve(txn_id, budget_id)
    )


@router.post("/{budget_id}/transactions/merge", response_model=TransactionResponse)
async def merge_transactions(
    budget_id: BudgetAccess,
    body: MergeTransactionsRequest,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> TransactionResponse:
    try:
        txn = await txn_service.merge(
            budget_id,
            body.transaction_ids,
            body.survivor_id,
            keep=body.keep.to_domain() if body.keep else None,
        )
    except (InvariantViolation, NotFoundError) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return TransactionResponse.model_validate(txn)


@router.post("/{budget_id}/transactions/merge/preview", response_model=MergePreviewResponse)
async def preview_merge_transactions(
    budget_id: BudgetAccess,
    body: MergeTransactionsRequest,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
) -> MergePreviewResponse:
    """What the merge above would leave behind for the same body, without
    writing. A read, sent as a POST because the arguments are the merge's
    own. A merge that would be refused answers 400 with the same reason, so
    a dialog can say why before anyone presses Merge."""
    try:
        preview = await txn_service.preview_merge(
            budget_id,
            body.transaction_ids,
            body.survivor_id,
            keep=body.keep.to_domain() if body.keep else None,
        )
    except (InvariantViolation, NotFoundError) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    return MergePreviewResponse.model_validate(preview)


@router.get("/{budget_id}/transactions/pending-review-count", response_model=PendingReviewCount)
async def get_pending_review_count(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> PendingReviewCount:
    counts = await txn_repo.count_pending_review(budget_id)
    return PendingReviewCount(**counts)


@router.get("/accounts/{account_id}/pending-review-count", response_model=PendingReviewCount)
async def get_pending_review_count_for_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> PendingReviewCount:
    counts = await txn_repo.count_pending_review_for_account(account_id)
    return PendingReviewCount(**counts)


# ─── Payees ───────────────────────────────────────────────────────────────────


@router.get("/{budget_id}/payees", response_model=list[PayeeWithCount])
async def list_payees(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
) -> list[PayeeWithCount]:
    rows = await payee_repo.get_all_with_counts(budget_id)
    return [
        PayeeWithCount(
            **PayeeResponse.model_validate(p).model_dump(),
            transaction_count=count,
            last_used=last_used,
            scheduled_count=scheduled_count,
        )
        for p, count, last_used, scheduled_count in rows
    ]


@router.get("/{budget_id}/payees/duplicates", response_model=list[DuplicatePayeeGroup])
async def find_duplicate_payees(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    threshold: int = Query(75, ge=60, le=90),
) -> list[DuplicatePayeeGroup]:
    """Find groups of similar payees that may be duplicates.

    Uses fuzzy string matching to identify payees with similar names.
    Groups are sorted by total transaction count descending.
    Threshold: 60-90 (higher = stricter matching, fewer but more confident results)
    """
    groups = await payee_repo.find_duplicate_groups(budget_id, threshold=threshold)
    return [
        DuplicatePayeeGroup(
            payees=[
                DuplicatePayeeEntry(
                    id=p["id"], name=p["name"], transaction_count=p["transaction_count"]
                )
                for p in g["payees"]
            ],
            similarity=g["similarity"],
        )
        for g in groups
    ]


@router.get("/{budget_id}/payees/{payee_id}/category-guess", response_model=CategoryGuessResponse)
async def guess_payee_category(
    budget_id: BudgetAccess,
    payee_id: uuid.UUID,
    current_user: CurrentUser,
    txn_service: Annotated[TransactionService, Depends(get_transaction_service)],
    amount: Decimal = Query(..., max_digits=14, decimal_places=2),
) -> CategoryGuessResponse:
    """What Save would file a new row for this payee and amount to, so the
    editors can show it first. The same function `_create` calls.

    Both of its queries are scoped to `budget_id`, so a payee id from another
    budget answers null rather than leaking anything. Not offered for a
    tracking account's rows — the editors know the account; this does not.
    """
    return CategoryGuessResponse(
        category_id=await txn_service.guess_category_for(budget_id, payee_id, amount)
    )


@router.get("/{budget_id}/payees/nearby", response_model=list[NearbyPayeeResponse])
async def nearby_payees(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
    radius_m: int = Query(500, ge=50, le=5000),
    limit: int = Query(8, ge=1, le=25),
) -> list[NearbyPayeeResponse]:
    """Payees the user has transacted with near a point, closest first.

    Bounding-box prefilter in SQL, exact haversine here — no PostGIS needed at
    household scale. Only opt-in located transactions contribute.
    """
    min_lat, max_lat, min_lng, max_lng = bounding_box(lat, lng, radius_m)
    rows = await payee_repo.get_located_visits(budget_id, min_lat, max_lat, min_lng, max_lng)

    grouped: dict[uuid.UUID, dict] = {}
    for payee_id, name, default_category_id, t_lat, t_lng, t_date in rows:
        dist = haversine_m(lat, lng, t_lat, t_lng)
        if dist > radius_m:
            continue
        entry = grouped.get(payee_id)
        if entry is None:
            grouped[payee_id] = {
                "id": payee_id,
                "name": name,
                "default_category_id": default_category_id,
                "distance_m": dist,
                "visit_count": 1,
                "last_date": t_date,
            }
        else:
            entry["distance_m"] = min(entry["distance_m"], dist)
            entry["visit_count"] += 1
            if t_date > entry["last_date"]:
                entry["last_date"] = t_date

    ranked = sorted(grouped.values(), key=lambda e: e["distance_m"])[:limit]
    return [NearbyPayeeResponse(**e) for e in ranked]


@router.post(
    "/{budget_id}/payees",
    response_model=PayeeResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_payee(
    budget_id: BudgetAccess,
    body: PayeeCreate,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> PayeeResponse:
    # find-or-create: only log when a payee actually gets created
    existing = await payee_repo.find_by_name(budget_id, body.name)
    payee = existing or await payee_repo.create(budget_id=budget_id, name=body.name)
    if existing is None:
        await recorder.record(
            budget_id=budget_id,
            entity_type="payee",
            entity_id=payee.id,
            action="create",
            after=snapshot("payee", payee),
        )
    return PayeeResponse.model_validate(await payee_repo.get_with_tags(payee.id))


@router.patch("/payees/{payee_id}", response_model=PayeeResponse)
async def update_payee(
    payee_id: PayeeAccess,
    body: PayeeUpdate,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> PayeeResponse:
    # exclude_unset (not exclude_none) so an explicit null clears nullable
    # fields like mapping_samples and match_pattern; name stays required.
    changes = body.model_dump(exclude_unset=True)
    if changes.get("name") is None:
        changes.pop("name", None)
    owner = await payee_repo.get(payee_id)
    if owner is not None and changes.get("default_category_id") is not None:
        await require_in_budget(
            payee_repo.session,
            Category,
            changes["default_category_id"],
            owner.budget_id,
            "Category",
        )
    before = snapshot("payee", owner) if owner is not None else None
    updated = await payee_repo.update(payee_id, **changes)
    if owner is not None and before is not None:
        after = snapshot("payee", updated)
        if snapshots_match(after, before):
            await recorder.record(
                budget_id=owner.budget_id,
                entity_type="payee",
                entity_id=payee_id,
                action="update",
                before=before,
                after=after,
            )
    return PayeeResponse.model_validate(await payee_repo.get_with_tags(payee_id))


async def _delete_payee(
    payee_repo: PayeeRepository, recorder: ChangeRecorder, payee: Payee
) -> None:
    """Delete one payee and record it — the one way either endpoint does.

    A transfer payee is refused. It is not a name somebody chose: it is how a
    transfer's other account is written on the row, and the account owns it.
    The Payees page never lists one, so this only ever answers a request made
    by hand.
    """
    if payee.transfer_account_id is not None:
        raise InvariantViolation("A transfer payee belongs to its account and cannot be deleted")
    before = snapshot("payee", payee)
    await payee_repo.delete(payee.id)
    await recorder.record(
        budget_id=payee.budget_id,
        entity_type="payee",
        entity_id=payee.id,
        action="delete",
        before=before,
    )


@router.delete("/payees/{payee_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_payee(
    payee_id: PayeeAccess,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> None:
    payee = await payee_repo.get_or_raise(payee_id)
    try:
        await _delete_payee(payee_repo, recorder, payee)
    except InvariantViolation as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.post("/{budget_id}/payees/bulk-delete", response_model=BulkActionResult)
async def bulk_delete_payees(
    budget_id: BudgetAccess,
    body: BulkPayeeDelete,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> BulkActionResult:
    """Delete several payees as one undoable step.

    Clearing out the payees nothing uses was a delete and a confirm per row.
    Everything recorded here shares one change-log batch, so one Undo brings
    all of them back; each refusal is reported rather than failing the rest,
    the same contract as the transaction bulk actions.
    """
    updated: list[uuid.UUID] = []
    failed: list[BulkItemFailure] = []
    with recorder.batch() as batch_id:
        for payee_id in dict.fromkeys(body.payee_ids):
            payee = await payee_repo.get(payee_id)
            # Another budget's payee is "not found" here, never "forbidden":
            # the id came in a body, so nothing has checked it belongs.
            if payee is None or payee.budget_id != budget_id:
                failed.append(BulkItemFailure(id=payee_id, reason="Payee not found"))
                continue
            try:
                await _delete_payee(payee_repo, recorder, payee)
                updated.append(payee_id)
            except InvariantViolation as e:
                failed.append(BulkItemFailure(id=payee_id, reason=str(e)))
    return BulkActionResult(updated=updated, failed=failed, batch_id=batch_id if updated else None)


@router.post("/payees/{payee_id}/merge", response_model=PayeeMergeResult)
async def merge_payee(
    payee_id: PayeeAccess,
    body: PayeeMergeRequest,
    current_user: CurrentUser,
    payee_repo: Annotated[PayeeRepository, Depends(get_payee_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> PayeeMergeResult:
    if payee_id == body.target_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot merge a payee into itself",
        )
    source = await payee_repo.get_or_raise(payee_id)
    source_before = snapshot("payee", source)
    try:
        moved = await payee_repo.merge(payee_id, body.target_id)
    except InvariantViolation as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    change = await recorder.record(
        budget_id=source.budget_id,
        entity_type="payee",
        entity_id=payee_id,
        action="merge",
        before={**source_before, "_transaction_ids": [str(t) for t in moved]},
        after={"merged_into": str(body.target_id)},
    )
    return PayeeMergeResult(change_id=change.id)
