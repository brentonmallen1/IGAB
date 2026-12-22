import logging
import uuid
from datetime import UTC, datetime
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, status

from igab.api.route import CommitRoute
from igab.api.v1.schemas.simplefin import (
    AccountSyncStatusResponse,
    LinkSimpleFINRequest,
    RateLimitStatus,
    RefusedAnchorInfo,
    RejectAllMatchesResponse,
    SimpleFINConfigResponse,
    SimpleFINConnectionResponse,
    SimpleFINSetupRequest,
    SimpleFINUpdateRequest,
    SyncAllResult,
    SyncHealthResponse,
    SyncResult,
    SyncRunDetailResponse,
    SyncRunListResponse,
    SyncRunResponse,
    SyncRunUndoResult,
    TransactionMatchResponse,
    UnservedAccount,
)
from igab.api.v1.schemas.transaction import AcceptMatchRequest
from igab.db.models import Account, SimpleFINConnection
from igab.dependencies import (
    AccountAccess,
    BudgetAccess,
    ConnectionAccess,
    ConnectionManager,
    CurrentUser,
    MatchAccess,
    SessionDep,
    get_account_repo,
    get_change_recorder,
    get_simplefin_service,
    get_sync_run_repo,
    get_transaction_matching_service,
    get_undo_service,
)
from igab.domain.bank_balance import drift_is_a_fault, drift_record
from igab.domain.exceptions import NotFoundError
from igab.domain.sync_attention import Findings, current_findings, refusal_text
from igab.domain.sync_window import accounts_behind_lapse
from igab.integrations.simplefin.encryption import (
    GENERATE_KEY_COMMAND,
    SimpleFINNotConfigured,
    key_problem,
)
from igab.repositories.account_repo import AccountRepository
from igab.repositories.sync_run_repo import SyncRunRepository
from igab.services.budget_membership import may_manage_connection, roles_in
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.services.simplefin_service import RateLimitError, SimpleFINService
from igab.services.transaction_matching_service import TransactionMatchingService
from igab.services.undo_service import BatchUndo, UndoService

logger = logging.getLogger(__name__)

router = APIRouter(route_class=CommitRoute)

_CREATE_URL = "https://beta-bridge.simplefin.org/simplefin/create"


def _setup_error_message(exc: Exception) -> str:
    name = type(exc).__name__
    msg = str(exc)

    if isinstance(exc, SimpleFINNotConfigured):
        # Never blame the token for this: setup() checks the key *before* the
        # exchange, so the token the user pasted is still unused.
        return (
            f"{msg} Your setup token was not used — it will still work once the key is "
            f"set. Generate one with: {GENERATE_KEY_COMMAND}"
        )
    # Only the token's own decode failure, matched on the message the client
    # raises. A blanket `isinstance(exc, ValueError)` used to land here, which
    # is how a missing encryption key was reported as an invalid token — and
    # sent people back to burn a fresh token on every retry.
    if "base64" in msg.lower() or "decode" in msg.lower():
        return (
            "Invalid setup token — make sure you copied the full token from "
            f"{_CREATE_URL} and haven't used it before."
        )
    if isinstance(exc, httpx.HTTPStatusError):
        code = exc.response.status_code
        if code in (401, 403, 404, 410):
            return (
                f"SimpleFIN rejected the token (HTTP {code}). "
                "Tokens are single-use and expire quickly — generate a new one at "
                f"{_CREATE_URL} and connect within a minute or two."
            )
        if code >= 500:
            return f"SimpleFIN returned a server error (HTTP {code}). Try again in a moment."
        return f"SimpleFIN rejected the request (HTTP {code}): {exc.response.text[:120]}"
    if isinstance(exc, httpx.TimeoutException):
        return "Timed out contacting SimpleFIN. Check your network and try again."
    if isinstance(exc, httpx.ConnectError):
        return "Could not reach SimpleFIN. Check your internet connection and try again."
    # Fallback — still more useful than a raw traceback
    return f"Setup failed ({name}): {msg}"


@router.get("/simplefin/config", response_model=SimpleFINConfigResponse)
async def get_simplefin_config(current_user: CurrentUser) -> SimpleFINConfigResponse:
    """Whether bank sync can run on this server, and what to do if it cannot.

    The UI asks before showing the setup form, so a server without an
    encryption key says so up front instead of after the user has spent a
    single-use SimpleFIN token on it.
    """
    problem = key_problem()
    return SimpleFINConfigResponse(
        configured=problem is None,
        problem=problem,
        generate_key_command=GENERATE_KEY_COMMAND,
    )


async def _served(
    session: SessionDep, user_id: uuid.UUID, conns: list[SimpleFINConnection]
) -> list[SimpleFINConnectionResponse]:
    """Connections as one person is shown them: the row's own facts, and
    whether THEY may manage it. The one place a connection is serialized."""
    roles = await roles_in(session, user_id, {c.budget_id for c in conns})
    return [
        SimpleFINConnectionResponse(
            id=c.id,
            budget_id=c.budget_id,
            user_id=c.user_id,
            can_manage=may_manage_connection(
                roles.get(c.budget_id), connected_it=c.user_id == user_id
            ),
            last_sync_at=c.last_sync_at,
            sync_enabled=c.sync_enabled,
            sync_hours=c.sync_hours,
            global_requests_today=c.global_requests_today,
            account_requests_today=c.account_requests_today,
            last_sync_error=c.last_sync_error,
            last_sync_error_at=c.last_sync_error_at,
            created_at=c.created_at,
            updated_at=c.updated_at,
        )
        for c in conns
    ]


@router.post("/simplefin/setup", response_model=SimpleFINConnectionResponse, status_code=201)
async def setup_simplefin(
    body: SimpleFINSetupRequest,
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SimpleFINConnectionResponse:
    """Connect a bank to a budget. Any member may: it is their bank, and
    the budget's connection from then on."""
    try:
        conn = await svc.setup(budget_id, current_user.id, body.setup_token)
    except Exception as e:
        logger.exception("SimpleFIN setup failed")
        raise HTTPException(
            status_code=(
                status.HTTP_503_SERVICE_UNAVAILABLE
                if isinstance(e, SimpleFINNotConfigured)
                else status.HTTP_400_BAD_REQUEST
            ),
            detail=_setup_error_message(e),
        ) from e
    return (await _served(session, current_user.id, [conn]))[0]


@router.get("/simplefin/connections", response_model=list[SimpleFINConnectionResponse])
async def list_connections(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> list[SimpleFINConnectionResponse]:
    """The budget's bank connections — the same list for every member."""
    return await _served(session, current_user.id, await svc.list_connections(budget_id))


@router.put("/simplefin/connections/{connection_id}", response_model=SimpleFINConnectionResponse)
async def update_connection(
    connection_id: ConnectionAccess,
    body: SimpleFINUpdateRequest,
    current_user: CurrentUser,
    session: SessionDep,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SimpleFINConnectionResponse:
    updates = body.model_dump(exclude_none=True)
    conn = await svc.update_connection(connection_id, **updates)
    return (await _served(session, current_user.id, [conn]))[0]


# Connection lifecycle is deliberately absent from the change log (see
# change_log.py's exclusion list): a connection is a credential, and a log
# entry could neither re-create one from a spent setup token nor bring a
# removed one back. The budget-visible effects of a sync — the transactions
# — record through TransactionService as source="system".
@router.delete("/simplefin/connections/{connection_id}", status_code=204)
async def delete_connection(
    connection_id: ConnectionManager,
    current_user: CurrentUser,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> None:
    await svc.delete(connection_id)


@router.get("/simplefin/connections/{connection_id}/status", response_model=RateLimitStatus)
async def get_connection_status(
    connection_id: ConnectionAccess,
    current_user: CurrentUser,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> RateLimitStatus:
    conn = await svc.repo.get(connection_id)
    if conn is None:
        raise HTTPException(status_code=404, detail="Connection not found")
    return RateLimitStatus(**svc.get_rate_limit_status(conn))


@router.get("/simplefin/connections/{connection_id}/accounts")
async def get_remote_accounts(
    connection_id: ConnectionManager,
    current_user: CurrentUser,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> list[dict]:
    """The bank's accounts, for the link picker — a request to the bridge
    that counts against the all-accounts quota, so it can be refused.

    Every account the bank offers, including ones never brought into this
    budget, which is why it is the connecting person's or an owner's to ask."""
    try:
        return await svc.get_remote_accounts(connection_id)
    except RateLimitError as e:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"{e} Listing the bank's accounts uses the same daily quota as Sync All.",
            headers={"Retry-After": str(_seconds_until(e.resets_at))},
        ) from e
    except httpx.HTTPError as e:
        # The request was counted before it was made. A raised error rolls
        # the session back, which would uncount it — so keep the count, then
        # say what the bridge did.
        await svc.session.commit()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"SimpleFIN could not list the bank's accounts: {_bridge_failure(e)}",
        ) from e


def _seconds_until(iso: str) -> int:
    return max(0, int((datetime.fromisoformat(iso) - datetime.now(UTC)).total_seconds()))


def _bridge_failure(exc: httpx.HTTPError) -> str:
    if isinstance(exc, httpx.HTTPStatusError):
        return f"HTTP {exc.response.status_code}"
    return type(exc).__name__


@router.post("/simplefin/connections/{connection_id}/sync", response_model=SyncResult)
async def sync_connection(
    connection_id: ConnectionAccess,
    current_user: CurrentUser,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SyncResult:
    """Sync one connection into its own budget. No budget is named: the
    connection has exactly one.

    Every account it serves: one account is synced through
    `POST /accounts/{id}/simplefin-sync`, which finds the connection that
    serves it. This route used to take a SimpleFIN account id as well and
    pass it on unchecked — an account of another connection named here."""
    result = await svc.sync(connection_id)
    return SyncResult(**result)


@router.post("/{budget_id}/simplefin/sync-all", response_model=SyncAllResult)
async def sync_all_connections(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SyncAllResult:
    """Sync every connection the budget has, in one go.

    The Accounts page's "Sync All" only ever reached `connections[0]`, so a
    second bank was never synced by it. This is the one implementation the
    page, the sidebar and the command palette all call.
    """
    result = await svc.sync_all(budget_id)
    return SyncAllResult(**result)


async def _recorded_account_update(
    recorder: ChangeRecorder, account_repo: AccountRepository, account_id, **updates
) -> None:
    """The one spelling of "change account fields and record it" for the
    bank-link endpoints — linking is a user decision, so it undoes."""
    account = await account_repo.get_or_raise(account_id)
    before = snapshot("account", account)
    updated = await account_repo.update(account_id, **updates)
    after = snapshot("account", updated)
    if snapshots_match(after, before):  # non-empty diff — something changed
        await recorder.record(
            budget_id=updated.budget_id,
            entity_type="account",
            entity_id=updated.id,
            action="update",
            before=before,
            after=after,
        )


@router.post("/accounts/{account_id}/link-simplefin", status_code=204)
async def link_account(
    account_id: AccountAccess,
    body: LinkSimpleFINRequest,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> None:
    # The connection named must be one of this account's own budget's: a
    # link that pointed an account at another budget's bank would have that
    # budget's runs writing here.
    account = await account_repo.get_or_raise(account_id)
    conn = await svc.repo.get(body.connection_id)
    if conn is None or conn.budget_id != account.budget_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Connection not found")
    # A relink also forgets when the account last synced, so the next run
    # asks the bank for the full window rather than the days since the run
    # that served nothing. The first relink after the bridge re-issued an
    # account id was followed by a sync anchored to the broken run's own
    # stamp, and the days the broken link had missed were never requested.
    await _recorded_account_update(
        recorder,
        account_repo,
        account_id,
        simplefin_account_id=body.simplefin_account_id,
        simplefin_account_name=body.simplefin_account_name,
        simplefin_connection_id=conn.id,
        last_simplefin_sync_at=None,
    )


@router.post("/accounts/{account_id}/simplefin-refetch", response_model=SyncResult)
async def refetch_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SyncResult:
    """Ask the bank for the full window again, for this account only.

    The recovery after a gap: forget when the account last synced and run an
    account-scoped sync, so the request reaches back the bridge's whole
    90 days. Safe to press at any time — rows the register already holds
    re-stamp or skip, and only what is missing imports — which is what makes
    it a button rather than a support procedure.

    Which connection to ask is the account's own. The request used to name
    one, and the page naming it sent whichever connection it had listed
    first.
    """
    account = await account_repo.get_or_raise(account_id)
    connection_id = await _serving_connection(account, svc)
    await account_repo.update(account_id, last_simplefin_sync_at=None)
    result = await svc.sync(connection_id, account_simplefin_id=account.simplefin_account_id)
    return SyncResult(**result)


@router.post("/accounts/{account_id}/simplefin-sync", response_model=SyncResult)
async def sync_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    svc: Annotated[SimpleFINService, Depends(get_simplefin_service)],
) -> SyncResult:
    """Sync one account, through the connection that serves it.

    The sidebar, the Accounts page and the account itself each picked a
    connection to send — the budget's first — so with two banks one bank's
    account went to the other bank's feed. Which connection is the server's
    to say, here and in the refetch above, from the one helper."""
    account = await account_repo.get_or_raise(account_id)
    connection_id = await _serving_connection(account, svc)
    result = await svc.sync(connection_id, account_simplefin_id=account.simplefin_account_id)
    return SyncResult(**result)


async def _serving_connection(account: Account, svc: SimpleFINService) -> uuid.UUID:
    """The connection a one-account request goes through: the one the
    account names. In a budget with one connection that is the one, said or
    not yet; with several, an account that names none waits for the first
    run whose feed offers it, and is not guessed."""
    if not account.simplefin_account_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Account is not linked")
    await svc.claim_for_sole(account.budget_id)
    await svc.session.refresh(account)
    if account.simplefin_connection_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "This account is not tied to one of the budget's bank connections yet. "
                "Run Sync All once: the connection that offers it takes it from there."
            ),
        )
    return account.simplefin_connection_id


@router.delete("/accounts/{account_id}/link-simplefin", status_code=204)
async def unlink_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
) -> None:
    await _recorded_account_update(
        recorder,
        account_repo,
        account_id,
        simplefin_account_id=None,
        simplefin_account_name=None,
        simplefin_connection_id=None,
    )


@router.get("/accounts/{account_id}/sync-status", response_model=AccountSyncStatusResponse)
async def get_account_sync_status(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
) -> AccountSyncStatusResponse:
    account = await account_repo.get_or_raise(account_id)
    return AccountSyncStatusResponse.model_validate(account)


@router.patch("/accounts/{account_id}/simplefin-settings", status_code=204)
async def update_account_simplefin_settings(
    account_id: AccountAccess,
    current_user: CurrentUser,
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    recorder: Annotated[ChangeRecorder, Depends(get_change_recorder)],
    simplefin_sync_enabled: bool | None = None,
) -> None:
    updates: dict = {}
    if simplefin_sync_enabled is not None:
        updates["simplefin_sync_enabled"] = simplefin_sync_enabled
    if updates:
        await _recorded_account_update(recorder, account_repo, account_id, **updates)


# ── Transaction match review ─────────────────────────────────────────────────


@router.get(
    "/simplefin/matches",
    response_model=list[TransactionMatchResponse],
)
async def list_pending_matches(
    current_user: CurrentUser,
    matching_svc: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
    budget_id: BudgetAccess,
) -> list[TransactionMatchResponse]:
    matches = await matching_svc.match_repo.get_pending_for_budget(budget_id)
    return [TransactionMatchResponse.model_validate(m) for m in matches]


@router.get(
    "/accounts/{account_id}/pending-matches",
    response_model=list[TransactionMatchResponse],
)
async def list_pending_matches_for_account(
    account_id: AccountAccess,
    current_user: CurrentUser,
    matching_svc: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
) -> list[TransactionMatchResponse]:
    matches = await matching_svc.match_repo.get_pending_for_account(account_id)
    return [TransactionMatchResponse.model_validate(m) for m in matches]


@router.post("/simplefin/matches/{match_id}/accept", status_code=204)
async def accept_match(
    match_id: MatchAccess,
    current_user: CurrentUser,
    matching_svc: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
    body: AcceptMatchRequest | None = None,
) -> None:
    from igab.domain.exceptions import InvariantViolation

    try:
        await matching_svc.accept_match(
            match_id, keep=body.keep.to_domain() if body and body.keep else None
        )
    except InvariantViolation as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e


@router.post("/simplefin/matches/{match_id}/reject", status_code=204)
async def reject_match(
    match_id: MatchAccess,
    current_user: CurrentUser,
    matching_svc: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
) -> None:
    await matching_svc.reject_match(match_id)


@router.post(
    "/accounts/{account_id}/pending-matches/reject-all",
    response_model=RejectAllMatchesResponse,
)
async def reject_all_pending_matches(
    account_id: AccountAccess,
    current_user: CurrentUser,
    matching_svc: Annotated[TransactionMatchingService, Depends(get_transaction_matching_service)],
) -> RejectAllMatchesResponse:
    """Keep every open pair on the account separate, as one undoable change —
    the way out of a review queue that is all false alarms."""
    rejected, batch_id = await matching_svc.reject_all_pending(account_id)
    return RejectAllMatchesResponse(rejected=rejected, batch_id=batch_id)


# ─── Sync log ─────────────────────────────────────────────────────────────────
#
# Literal sub-paths are declared BEFORE the `{run_id}` route: FastAPI matches
# in declaration order, so "/sync-runs/health" would otherwise be parsed as a
# run id and 422 on the UUID. Same trap as the note in ai_chat.py.


@router.get("/{budget_id}/simplefin/sync-runs/health", response_model=SyncHealthResponse)
async def get_sync_health(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    runs: Annotated[SyncRunRepository, Depends(get_sync_run_repo)],
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
) -> SyncHealthResponse:
    """Whether anything about bank sync needs attention right now.

    This is what badges the nav. Each finding stands until a later run looks
    at the same thing again (`current_findings`): a finding from three runs
    ago would claim a link is broken after it was fixed, and an app that
    cries wolf is one whose badges get ignored — which is the failure mode
    this whole feature exists to correct. Each carries the id of the run it
    came from. A finding about an account the sync no longer takes —
    unlinked, closed, deleted, sync off — does not stand at all: no run will
    look at it again.
    """
    candidates = await runs.runs_for_health(budget_id)
    if not candidates:
        return SyncHealthResponse()

    failed: list[dict] = []
    needs_auth: list[dict] = []
    orphaned: list[dict] = []
    unserved: list[UnservedAccount] = []
    still_off: list[dict] = []
    refused: list[RefusedAnchorInfo] = []
    syncing = [a.id for a in await account_repo.get_syncing(budget_id)]
    for run, found in current_findings(candidates, syncing):
        failed.extend(
            {**f, "connection_id": run.connection_id, "run_id": run.id} for f in found.failed
        )
        # Which accounts each lapse is about is judged now, over every
        # account the connection syncs, not over the run's targets: a
        # one-account run still hears about every lapsed institution
        # (`domain.sync_window.accounts_behind_lapse`, the rule the run used).
        if found.needs_auth and run.connection_id is not None:
            accounts = await account_repo.get_syncing_for_connection(run.connection_id)
            refs = {str(a.id): a.simplefin_conn_ref for a in accounts}
            needs_auth.extend(
                {
                    **e,
                    "account_ids": accounts_behind_lapse(e.get("connection_id"), refs),
                    "run_id": run.id,
                }
                for e in found.needs_auth
            )
        # Each names the connection whose feed it was judged against: the
        # suggested replacement is an account on THAT feed, so that is the
        # connection a relink has to go through.
        orphaned.extend(
            {**o, "connection_id": run.connection_id, "run_id": run.id}
            for o in found.orphaned_links
        )
        unserved.extend(
            UnservedAccount(account_id=a.account_id, account_name=a.account_name, run_id=run.id)
            for a in found.unserved
        )
        # Drift is re-judged against the ledger as it stands now. The run
        # said "off by X"; the person then deleted the duplicates; the badge
        # must not go on saying X until the next hourly run happens to agree.
        for entry in found.balance_drift:
            try:
                account = await account_repo.get_or_raise(uuid.UUID(str(entry.get("account_id"))))
            except (NotFoundError, ValueError):
                continue
            drift = (await account_repo.drift_for([account]))[account.id]
            if drift is not None and drift_is_a_fault(
                drift, reconciled=account.last_reconciled_at is not None
            ):
                still_off.append(
                    {**drift_record(account.id, entry.get("account_name"), drift), "run_id": run.id}
                )
        # Not re-judged like drift: a refusal is a statement about what the
        # run declined to write, and nothing the user does to the register
        # afterwards makes it untrue. It clears on the next sync.
        refused.extend(
            RefusedAnchorInfo(
                account_id=r["account_id"] if isinstance(r, dict) else None,
                account_name=r["account_name"] if isinstance(r, dict) else None,
                connection_id=run.connection_id,
                text=refusal_text(r),
                run_id=run.id,
            )
            for r in found.refused_anchors
        )

    now = Findings(
        failed=failed,
        needs_auth=needs_auth,
        orphaned_links=orphaned,
        unserved=unserved,
        balance_drift=still_off,
        refused_anchors=refused,
    )
    return SyncHealthResponse(
        failed=failed,
        orphaned_links=orphaned,
        needs_auth=needs_auth,
        balance_drift=still_off,
        refused_anchors=refused,
        unserved=unserved,
        attention=now.attention,
        last_run_at=max(run.created_at for run in candidates),
    )


@router.post("/{budget_id}/simplefin/sync-runs/{run_id}/undo", response_model=SyncRunUndoResult)
async def undo_sync_run(
    budget_id: BudgetAccess,
    run_id: uuid.UUID,
    current_user: CurrentUser,
    runs: Annotated[SyncRunRepository, Depends(get_sync_run_repo)],
    undo: Annotated[UndoService, Depends(get_undo_service)],
) -> SyncRunUndoResult:
    """Take back what one run wrote — the imports, the adoptions, the rows
    it removed, the relink — as one unit. Rows the person has edited since
    are left alone and counted as skipped.

    This is the recovery a bad run needs and never had: ⌘Z skips sync
    changes by design, and "revert everything after a point" also reverts
    the person's own work since.
    """
    run = await runs.get(run_id)
    if run is None or run.budget_id != budget_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sync run not found")
    if run.change_batch_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This run predates per-run undo and cannot be taken back as a unit",
        )
    if run.undone_at is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Already undone")
    try:
        result = await undo.undo_batch_leniently(budget_id, run.change_batch_id)
    except NotFoundError:
        # Nothing was recorded — a run that imported nothing has nothing to
        # take back, and saying so is the honest outcome.
        result = BatchUndo([], [])
    await runs.mark_undone(run)
    return SyncRunUndoResult(undone=len(result.undone), skipped=len(result.skipped))


@router.get("/{budget_id}/simplefin/sync-runs", response_model=SyncRunListResponse)
async def list_sync_runs(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    runs: Annotated[SyncRunRepository, Depends(get_sync_run_repo)],
    limit: int = 50,
    offset: int = 0,
) -> SyncRunListResponse:
    rows, total = await runs.list_runs(budget_id=budget_id, limit=min(limit, 200), offset=offset)
    return SyncRunListResponse(
        runs=[SyncRunResponse.model_validate(r) for r in rows], total_count=total
    )


@router.get("/{budget_id}/simplefin/sync-runs/{run_id}", response_model=SyncRunDetailResponse)
async def get_sync_run(
    budget_id: BudgetAccess,
    run_id: uuid.UUID,
    current_user: CurrentUser,
    runs: Annotated[SyncRunRepository, Depends(get_sync_run_repo)],
) -> SyncRunDetailResponse:
    run = await runs.get(run_id)
    if run is None or run.budget_id != budget_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Sync run not found")
    return SyncRunDetailResponse.model_validate(run)
