import asyncio
import logging
import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.locks import lock_for_transaction
from igab.db.models import Account, Payee, SimpleFINConnection, Transaction
from igab.domain.bank_absence import (
    HOLD,
    KEPT,
    LINKED_TO_HOLD,
    POSTED,
    REMOVED,
    REPORTED_AGAIN,
    Absence,
    action_for,
    unreported_postings,
)
from igab.domain.bank_balance import (
    DriftExplanation,
    anchor_verdict,
    describe_drift,
    describe_refused_anchor,
    describe_skipped_anchor,
    drift_is_a_fault,
    drift_record,
)
from igab.domain.bank_identity import (
    FeedAccount,
    LinkAudit,
    LinkedAccount,
    audit_links,
)
from igab.domain.bank_posting import FeedRecord, Review
from igab.domain.enums import SkipReason
from igab.domain.exceptions import IGABError
from igab.domain.matching import (
    DATE_WINDOW_DAYS,
    DEDUP_DATE_WINDOW_DAYS,
    DEDUP_TIGHT_DATE_DAYS,
    MATCH_PASS_REACH,
    MatchCandidate,
    MatchDecision,
    decide_match,
    dedup_payee_score,
    dedup_score,
    settles_within,
)
from igab.domain.payee_names import STARTING_BALANCE_PAYEE
from igab.domain.sync_attention import refusal_record, refusal_text
from igab.domain.sync_window import (
    SyncWindow,
    accounts_behind_lapse,
    held_by_lapse,
    judged_from,
    live_window,
    window_anchor,
)
from igab.domain.transfers import PairableLeg, pair_legs
from igab.integrations.simplefin.client import SimpleFINClient, SimpleFINError, SimpleFINFeed
from igab.integrations.simplefin.encryption import (
    SimpleFINKeyMismatch,
    SimpleFINNotConfigured,
    decrypt,
    encrypt,
    require_configured,
)
from igab.integrations.simplefin.limits import ACCOUNT_DAILY_LIMIT, GLOBAL_DAILY_LIMIT
from igab.repositories.account_repo import AccountRepository
from igab.repositories.simplefin_repo import SimpleFINRepository
from igab.repositories.sync_run_repo import SyncRunRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.change_log import snapshot, snapshots_match
from igab.services.liability_service import LIABILITY_CLASSIFICATION
from igab.services.simplefin_frame import normalise_feed
from igab.services.transaction_matching_service import TransactionMatchingService
from igab.services.transaction_service import TransactionCreate, TransactionService
from igab.utils.clock import today_utc

logger = logging.getLogger(__name__)

MAX_RETRY_ATTEMPTS = 3
RETRY_BASE_DELAY = 2.0  # seconds, doubles each attempt

# A user row whose pending bank link vanished is offered for review against a
# posted row this run created when it scores at least this. Review only,
# never auto: the amounts differ by construction (an equal amount would have
# matched in the loop), so a human confirms the tip or the settled hold.
STALE_LINK_REVIEW_THRESHOLD = 0.5


def _feed_record(t: dict) -> FeedRecord:
    """One SimpleFIN feed row as the posting rule reads it."""
    # A missing/empty bank id must never dedup by sync_id ("" would collide
    # every id-less transaction into one row).
    sync_id = (t.get("id") or "").strip() or None
    posted_ts = t.get("posted")
    transacted_ts = t.get("transacted_at")
    timestamp = posted_ts or transacted_ts
    txn_date = (
        datetime.fromtimestamp(timestamp, tz=UTC).date()
        if isinstance(timestamp, (int, float)) and timestamp > 0
        else today_utc()
    )
    return FeedRecord(
        amount=Decimal(str(t.get("amount", "0"))),
        date=txn_date,
        posted=bool(posted_ts and posted_ts > 0),
        payee=t.get("payee") or t.get("description") or None,
        description=t.get("description") or None,
        sync_id=sync_id,
    )


@dataclass
class _Tally:
    """What one run has done so far — shared by the two posting passes."""

    imported: int = 0
    matched: int = 0
    adopted: int = 0
    review_queued: int = 0
    cleared: int = 0
    skips: Counter[SkipReason] = field(default_factory=Counter)
    imported_by_account: Counter[uuid.UUID] = field(default_factory=Counter)
    adopted_by_account: Counter[uuid.UUID] = field(default_factory=Counter)
    #: Rows claimed this run — matched candidates, review candidates, and
    #: rows we created. Excluded from later candidate queries so two
    #: identical feed rows can never collapse onto the same existing row
    #: (or onto each other, for id-less feeds).
    consumed_ids: set[uuid.UUID] = field(default_factory=set)
    #: Rows this run created, with the feed record each came from — the
    #: stale-link pass looks among them for a re-identified posting.
    created_this_run: list[tuple[Transaction, FeedRecord]] = field(default_factory=list)
    #: Bank rows this run posted in place: holds that settled under their own
    #: id. See `_rematch_posted_holds`.
    posted_holds: list[Transaction] = field(default_factory=list)


@dataclass(frozen=True)
class _AnchorOutcome:
    """What a first sync's opening anchor came to for one account."""

    row: Transaction | None = None
    #: One sentence for the fault line — the run is degraded by it.
    refusal: str | None = None
    #: One sentence for the run result — informational, never a fault.
    skipped_for_history: str | None = None


def _fault_summary(
    audit: LinkAudit,
    errors: list[SimpleFINError],
    drifts: Sequence[tuple[Account, DriftExplanation]] = (),
    refused_anchors: Sequence[str] = (),
) -> str | None:
    """The connection's error field, one finding per line, or None when all
    is well. Lines, not a "; "-joined sentence: three lapsed institutions
    read as one block nobody could parse.

    Orphaned links lead because they are the fault the user can fix and the
    one that silently stops an account importing. `con.auth` follows: the
    bridge is naming an institution whose credentials have lapsed, and the
    guide is explicit that those must be shown. A reconciled account whose
    ledger no longer matches the bank comes last: it is the sync's own
    admission that something did not arrive.
    """
    parts: list[str] = []
    for orphan in audit.orphaned:
        if orphan.suggested_feed_name:
            fix = f' — relink it to "{orphan.suggested_feed_name}"'
        elif orphan.may_need_auth:
            fix = " — an institution needs re-authenticating at the bridge"
        else:
            fix = " — relink it in account settings"
        parts.append(f'"{orphan.account_name}" is no longer offered by the bank{fix}')
    parts.extend(e.message for e in errors if e.needs_auth)
    parts.extend(describe_drift(account.name, drift) for account, drift in drifts)
    # Last, and never silent: a refused opening balance is the one outcome
    # the drift line above structurally cannot report.
    parts.extend(refused_anchors)
    return "\n".join(parts) or None


def _balances_agree(reported: Decimal | None, ledger: Decimal | None) -> bool | None:
    """Whether the bank and the ledger matched. None when either is unknown —
    which is not the same as disagreeing, and must not be recorded as one."""
    if reported is None or ledger is None:
        return None
    return reported == ledger


def _drift_records(drifts: list[tuple[Account, DriftExplanation]]) -> list[dict]:
    """The drift list as the run record and the result carry it."""
    return [drift_record(account.id, account.name, drift) for account, drift in drifts]


def _bank_error_records(feed: SimpleFINFeed, accounts: Sequence[Account]) -> list[dict]:
    """The bridge's errlist as the run record and the result carry it.

    A `con.auth` names the bridge's institution connection, so each one is
    recorded with the accounts behind it: `accounts` is every account the
    bank connection syncs (`AccountRepository.get_syncing_for_connection`),
    not only this run's targets, because a one-account run still hears about
    every lapsed institution. `accounts_behind_lapse` decides it — the rule
    that holds those accounts' stamps and that the health check asks again.
    """
    refs = {str(a.id): a.simplefin_conn_ref for a in accounts}
    records: list[dict] = []
    for e in feed.errors:
        record: dict = {"code": e.code, "message": e.message, "connection_id": e.connection_id}
        if e.needs_auth:
            record["account_ids"] = accounts_behind_lapse(e.connection_id, refs)
        records.append(record)
    return records


def _orphan_records(audit: LinkAudit) -> list[dict]:
    """The orphaned links as the run record and the result carry them."""
    return [
        {
            "account_id": str(o.account_id),
            "account_name": o.account_name,
            "stored_simplefin_id": o.stored_simplefin_id,
            "suggested_feed_id": o.suggested_feed_id,
            "suggested_feed_name": o.suggested_feed_name,
            "may_need_auth": o.may_need_auth,
        }
        for o in audit.orphaned
    ]


class RateLimitError(IGABError):
    """A bucket's daily budget is spent. `resets_at` is when it refills."""

    def __init__(self, message: str, resets_at: str) -> None:
        super().__init__(message)
        self.resets_at = resets_at


SyncType = Literal["global", "account"]


class _FetchFailed(Exception):
    """Every attempt at one request to the bridge failed. Carries the window
    that request asked for, so the run's record names the request that
    failed rather than the one the run began with."""

    def __init__(self, window: SyncWindow, error: Exception) -> None:
        super().__init__(str(error))
        self.window = window


class SimpleFINService:
    def __init__(
        self,
        session: AsyncSession,
        repo: SimpleFINRepository,
        account_repo: AccountRepository,
        txn_repo: TransactionRepository,
        txn_service: TransactionService,
        matching_service: TransactionMatchingService | None = None,
    ) -> None:
        self.session = session
        self.repo = repo
        self.account_repo = account_repo
        self.txn_repo = txn_repo
        self.txn_service = txn_service
        self.matching_service = matching_service
        self.client = SimpleFINClient()

    async def setup(
        self, budget_id: uuid.UUID, user_id: uuid.UUID, setup_token: str
    ) -> SimpleFINConnection:
        """Connect a bank to ``budget_id``. ``user_id`` is who did it — kept
        as the creator of record, not as the owner (see the model)."""
        # Before the exchange, not after: a setup token is single-use, so a
        # server with no encryption key would otherwise burn the user's token
        # and then refuse to store the result.
        require_configured()
        access_url = await self.client.claim_access_url(setup_token)
        encrypted = encrypt(access_url)
        conn = await self.repo.create(
            budget_id=budget_id, user_id=user_id, access_url_encrypted=encrypted
        )
        await self.claim_for_sole(budget_id)
        return conn

    async def list_connections(self, budget_id: uuid.UUID) -> list[SimpleFINConnection]:
        return await self.repo.get_all_for_budget(budget_id)

    async def claim_for_sole(self, budget_id: uuid.UUID) -> list[SimpleFINConnection]:
        """The one rule for an account that names no connection, where there
        is no choice to make: in a budget with a single connection, every
        bank-linked account is that connection's. The migration applied it
        once; this keeps it true as connections come and go — after a setup,
        after a removal, and at the start of every run.

        With two or more there is a choice, and it is not guessed: an account
        is claimed by the first run whose feed offers it (`_claim`).

        Returns the budget's connections, oldest first, for the caller that
        was about to ask.
        """
        conns = await self.repo.get_all_for_budget(budget_id)
        if len(conns) == 1:
            await self.account_repo.claim_unrouted_links(budget_id, conns[0].id)
        return conns

    async def sync_all(self, budget_id: uuid.UUID) -> dict:
        """Sync every connection a budget has.

        One connection failing — rate-limited, credentials rotated, bank down
        — must not stop the rest, so each outcome is collected rather than
        raised. `sync` already reports its own failures as an `error` key and
        records them on the connection, so there is nothing to catch here
        beyond the unexpected.

        The totals and the per-connection list are both returned: "imported 4"
        is not the whole story when a second bank was refused.
        """
        totals = {
            "imported": 0,
            "skipped": 0,
            "matched": 0,
            "adopted": 0,
            "review_queued": 0,
            "cleared": 0,
            "removed_pending": 0,
            "kept_unreported": 0,
            "anchored": 0,
        }
        skip_reasons: Counter[str] = Counter()
        outcomes: list[dict] = []
        for conn in await self.repo.get_all_for_budget(budget_id):
            result = await self.sync(conn.id)
            for key in totals:
                totals[key] += int(result.get(key) or 0)
            skip_reasons.update(result.get("skip_reasons") or {})
            outcomes.append(
                {
                    "connection_id": conn.id,
                    "imported": int(result.get("imported") or 0),
                    "skipped": int(result.get("skipped") or 0),
                    "adopted": int(result.get("adopted") or 0),
                    "error": result.get("error"),
                    # Per connection, not only in the totals: a broken link on
                    # one bank is the whole story of that connection's run,
                    # and a total of "skipped 586" hides which bank it was.
                    "orphaned_links": result.get("orphaned_links") or [],
                    "bank_errors": result.get("bank_errors") or [],
                    "balance_drift": result.get("balance_drift") or [],
                    "refused_anchors": result.get("refused_anchors") or [],
                    "anchors_skipped_for_history": (
                        result.get("anchors_skipped_for_history") or []
                    ),
                }
            )
        return {**totals, "skip_reasons": dict(skip_reasons), "connections": outcomes}

    async def update_connection(
        self, connection_id: uuid.UUID, **kwargs: object
    ) -> SimpleFINConnection:
        return await self.repo.update(connection_id, **kwargs)

    async def delete(self, connection_id: uuid.UUID) -> None:
        conn = await self.repo.get(connection_id)
        if conn is None:
            return
        await self.repo.delete(connection_id)
        # Its accounts keep their bank ids and name no connection now (the
        # foreign key sets null). If one connection is left, they are its.
        await self.claim_for_sole(conn.budget_id)

    async def get_remote_accounts(self, connection_id: uuid.UUID) -> list[dict]:
        """Every account the bridge offers this connection, for the link picker.

        An all-accounts request, so it draws on the global bucket like Sync
        All: refused with `RateLimitError` when the day's budget is spent, and
        counted before the bridge is asked, so a request that fails still
        counts. Under the connection's lock like a sync, so the counter this
        adds to is the one a concurrent run left behind.
        """
        conn = await self._lock_connection(connection_id)
        if conn is None:
            return []
        self._check_rate_limit(conn, "global")
        access_url = decrypt(conn.access_url_encrypted)
        await self._bump_request_count(conn, Counter({"global": 1}))
        return await self.client.get_accounts(access_url)

    def get_rate_limit_status(self, conn: SimpleFINConnection) -> dict:
        today = today_utc()
        is_new_day = conn.last_request_date != today
        global_used = 0 if is_new_day else conn.global_requests_today
        account_used = 0 if is_new_day else conn.account_requests_today
        return {
            "global_used": global_used,
            "global_remaining": max(0, GLOBAL_DAILY_LIMIT - global_used),
            "global_limit": GLOBAL_DAILY_LIMIT,
            "account_used": account_used,
            "account_remaining": max(0, ACCOUNT_DAILY_LIMIT - account_used),
            "account_limit": ACCOUNT_DAILY_LIMIT,
            "can_sync_global": global_used < GLOBAL_DAILY_LIMIT,
            "can_sync_account": account_used < ACCOUNT_DAILY_LIMIT,
            "resets_at": _next_midnight_utc(),
        }

    def _check_rate_limit(
        self, conn: SimpleFINConnection, sync_type: SyncType, pending: int = 0
    ) -> None:
        """`pending`: requests this run has already made against `sync_type`'s
        bucket and not yet counted."""
        today = today_utc()
        is_new_day = conn.last_request_date != today
        used = pending
        if not is_new_day:
            used += (
                conn.global_requests_today if sync_type == "global" else conn.account_requests_today
            )
        limit = GLOBAL_DAILY_LIMIT if sync_type == "global" else ACCOUNT_DAILY_LIMIT
        if used >= limit:
            raise RateLimitError(
                f"Daily {sync_type} sync limit of {limit} requests reached. "
                "Resets at midnight UTC.",
                resets_at=_next_midnight_utc(),
            )

    async def _bump_request_count(
        self, conn: SimpleFINConnection, requests: Counter[SyncType]
    ) -> None:
        """Add what a run asked the bridge to today's counters, per bucket —
        one run can draw on both (a per-account sync that has to look at the
        whole feed to find a reissued id).

        Written to every row that shares this access URL
        (`SimpleFINRepository.sharing_quota`), so each of them always reads
        the allowance as it stands: the check and the status readout stay a
        look at one row. `conn` was read under `_lock_connection`, which the
        sharers hold in common, so its counters are the latest any of them
        wrote.
        """
        today = today_utc()
        is_new_day = conn.last_request_date != today
        global_today = 0 if is_new_day else conn.global_requests_today
        account_today = 0 if is_new_day else conn.account_requests_today
        sharers = await self.repo.sharing_quota(conn)
        await self.repo.update_all(
            [c.id for c in sharers],
            last_request_date=today,
            global_requests_today=global_today + requests["global"],
            account_requests_today=account_today + requests["account"],
        )

    async def _lock_connection(self, connection_id: uuid.UUID) -> SimpleFINConnection | None:
        """Take the connection's lock for this transaction and return the
        connection as the last holder left it; None when there is none.

        The lock is on the access URL, not the row: rows that share one
        (`SimpleFINRepository.sharing_quota`) share its daily allowance, and
        two of them running at once would each count from the same starting
        figure. The oldest sharer's id stands for the URL.
        """
        conn = await self.repo.get(connection_id)
        if conn is None:
            return None
        sharers = await self.repo.sharing_quota(conn)
        await lock_for_transaction(self.session, sharers[0].id)
        # Read before the lock was held; the run that held it may have
        # counted requests since.
        await self.session.refresh(conn)
        return conn

    async def _fail(
        self,
        connection_id: uuid.UUID,
        budget_id: uuid.UUID,
        sync_type: SyncType,
        started_at: datetime,
        error: str,
        *,
        status: str = "error",
        window: SyncWindow | None = None,
    ) -> dict:
        """A run that could not proceed: recorded on the connection and in
        the sync log, then reported. A quota-throttled hourly run used to
        return an error dict the scheduler discarded — no log line, no error
        on the connection, no run — which is the nine-day failure's shape."""
        await self.repo.update(
            connection_id,
            last_sync_error=error,
            last_sync_error_at=datetime.now(UTC),
        )
        await SyncRunRepository(self.session).create(
            connection_id=connection_id,
            budget_id=budget_id,
            trigger="account" if sync_type == "account" else "global",
            status=status,
            window_start=window.start if window else None,
            window_end=window.end if window else None,
            duration_ms=int((datetime.now(UTC) - started_at).total_seconds() * 1000),
            error=error,
            accounts=[],
        )
        logger.warning(
            "simplefin: sync %s connection=%s %s: %s", sync_type, connection_id, status, error
        )
        return {"imported": 0, "skipped": 0, "error": error}

    @staticmethod
    def _lookback_window(
        targets: list[Account], first_sync: bool, oldest_open_hold: date | None
    ) -> SyncWindow:
        """The window to request, from when these accounts last synced.

        Anchored to the *earliest* `last_simplefin_sync_at` among the targets,
        so an account added to an established connection is not shortchanged
        by its neighbours' freshness — and a target with no stamp at all
        means the full window, not "ignore it". A relink clears the stamp
        for exactly this reason; the first version of this dropped missing
        stamps from the minimum, so a relinked account inherited the window
        of the runs that had served it nothing. `domain.sync_window` floors
        the result at the bridge's 90-day cap, and `oldest_open_hold` widens
        it to cover every row still linked to a hold (see `live_window`).

        Each target's stamp is read through `window_anchor`: the earlier of
        when we last synced it and when the bank last refreshed it, so a
        frozen bridge does not walk the window past the days it never served.
        """
        stamps: list[datetime] = []
        for account in targets:
            anchor = window_anchor(account.last_simplefin_sync_at, account.simplefin_balance_date)
            if anchor is None:
                stamps = []
                break
            stamps.append(anchor)
        return live_window(
            now=datetime.now(UTC),
            last_sync_at=min(stamps) if stamps else None,
            first_sync=first_sync,
            oldest_open_hold=oldest_open_hold,
        )

    @staticmethod
    def _account_filter(sync_type: SyncType, targets: list[Account]) -> list[str] | None:
        """What a run's request names: the one account an account sync was
        asked for, or nothing at all. Read from the targets rather than the
        argument so a refetch after a relink names the id the account has
        now. A global run never filters — not even to leave out accounts
        whose sync is off — because a filtered request draws on the other
        quota, and the link audit needs the whole feed to see a reissued id.
        """
        if sync_type == "global":
            return None
        return list(
            dict.fromkeys(a.simplefin_account_id for a in targets if a.simplefin_account_id)
        )

    async def _fetch_feed(
        self,
        access_url: str,
        window: SyncWindow,
        bucket: SyncType,
        requests: Counter[SyncType],
        account_ids: list[str] | None = None,
    ) -> SimpleFINFeed:
        """One request to the bridge, retried; raises `_FetchFailed`.

        Every attempt is added to `requests[bucket]` as it is made: a retry
        reaches the bridge as surely as the first try, and so does an attempt
        that fails — the run that gave up after three used to count none.
        """
        last_error: Exception | None = None
        for attempt in range(MAX_RETRY_ATTEMPTS):
            requests[bucket] += 1
            try:
                return await self.client.get_feed(
                    access_url, since=window.start, account_ids=account_ids
                )
            except Exception as exc:
                last_error = exc
                if attempt < MAX_RETRY_ATTEMPTS - 1:
                    await asyncio.sleep(RETRY_BASE_DELAY * (2**attempt))
        assert last_error is not None
        raise _FetchFailed(window, last_error) from last_error

    async def _fetch_again(
        self,
        conn: SimpleFINConnection,
        access_url: str,
        window: SyncWindow,
        bucket: SyncType,
        requests: Counter[SyncType],
        account_ids: list[str] | None,
        purpose: str,
    ) -> SimpleFINFeed | None:
        """A further request inside a run that has already fetched once.

        Only a run's first request is checked before the run begins; this
        one is checked against what is left of `bucket` once this run's own
        requests are counted. With no headroom it is not made, and None says
        so — the run carries on with the feed in hand. A failure raises like
        the first request's.
        """
        try:
            self._check_rate_limit(conn, bucket, pending=requests[bucket])
        except RateLimitError as exc:
            logger.warning("simplefin: %s deferred to the next run: %s", purpose, exc)
            return None
        return await self._fetch_feed(access_url, window, bucket, requests, account_ids)

    async def sync(
        self,
        connection_id: uuid.UUID,
        account_simplefin_id: str | None = None,
    ) -> dict:
        """Sync one connection into its budget: every account of its whose
        sync is on, or the one account named by `account_simplefin_id`.

        Which budget is the connection's own — not an argument. It was one,
        and the hourly job passed every budget the connection's owner
        belonged to in turn.

        That argument is the whole rule for what is asked and what it costs.
        One account asked for: the request names it (`account=`) and counts
        against the per-account quota. Everything: no filter, and the
        all-accounts quota. Decided here, once, so the request the bridge
        sees and the counter it is charged to cannot disagree.
        """
        sync_type: SyncType = "account" if account_simplefin_id else "global"
        started_at = datetime.now(UTC)
        # One sync per connection at a time, for the length of this
        # transaction. The hourly job and a person pressing Sync can land in
        # the same second on different sessions; without this each computes
        # its own candidates for the same feed rows, and the second to commit
        # either duplicates a row or re-points one the first already claimed.
        # Taken before the connection is read, so the request counters this
        # run adds to are the ones the other run left behind.
        conn = await self._lock_connection(connection_id)
        if conn is None:
            return {"imported": 0, "skipped": 0, "error": "Connection not found"}
        budget_id = conn.budget_id

        if not conn.sync_enabled:
            return {"imported": 0, "skipped": 0, "error": "Sync is disabled for this connection"}

        try:
            self._check_rate_limit(conn, sync_type)
        except RateLimitError as e:
            return await self._fail(
                connection_id, budget_id, sync_type, started_at, str(e), status="rate_limited"
            )

        # Which accounts this run may be about: the connection's own, and
        # any that name no connection yet. Other connections' accounts are
        # not this run's to audit, relink or import into — a run used to take
        # every linked account in the budget, so with two banks connected
        # each one's run reported the other's accounts as broken links.
        siblings = await self.claim_for_sole(budget_id)
        # A named account syncs even with its sync off; a whole-budget sync
        # takes only the accounts whose sync is on.
        pool = (
            await self.account_repo.get_linked_simplefin_accounts(budget_id)
            if account_simplefin_id
            else await self.account_repo.get_syncing(budget_id)
        )
        candidates = [a for a in pool if a.simplefin_connection_id in (None, conn.id)]
        if account_simplefin_id:
            candidates = [a for a in candidates if a.simplefin_account_id == account_simplefin_id]

        if not candidates:
            return {"imported": 0, "skipped": 0, "error": "No linked accounts to sync"}

        # Sized from the candidates: an account this run turns out not to
        # serve can only widen what is asked, never narrow it.
        oldest_hold = await self.txn_repo.oldest_open_hold([a.id for a in candidates], "simplefin")
        window = self._lookback_window(
            candidates, any(not a.first_sync_complete for a in candidates), oldest_hold
        )

        try:
            access_url = decrypt(conn.access_url_encrypted)
        except (SimpleFINNotConfigured, SimpleFINKeyMismatch) as exc:
            # Recorded like any other sync failure so the connection carries
            # the reason in the UI, rather than the request 500-ing with
            # "Internal server error" every time the scheduler runs.
            return await self._fail(connection_id, budget_id, sync_type, started_at, str(exc))

        # What this run asks the bridge, per bucket — counted as it goes, and
        # added to the connection once, whether the run finishes or not.
        requests: Counter[SyncType] = Counter()
        try:
            feed_data = await self._fetch_feed(
                access_url, window, sync_type, requests, self._account_filter(sync_type, candidates)
            )
            targets = await self._claim(conn, candidates, feed_data, siblings)
            if not targets:
                # Asked, and none of it was this connection's. The request
                # still reached the bridge.
                await self._bump_request_count(conn, requests)
                return {"imported": 0, "skipped": 0, "error": "No linked accounts to sync"}
            # Which accounts have never completed a sync — captured before
            # the flag flips below, because those are the ones whose ledger
            # gets an opening anchor once this run's rows are in.
            first_sync_ids = {a.id for a in targets if not a.first_sync_complete}
            is_first_sync = bool(first_sync_ids)

            # Everything this run writes — imports, adoptions, relinks, the
            # rows it removes, the merges it accepts — is one change-log
            # batch, so the run can be taken back as a unit from the sync
            # log. ⌘Z never reaches these (they are not the person's own
            # edits); this is their undo.
            run_batch = self.txn_service.changes.batch()
            run_batch_id = run_batch.__enter__()
            try:
                return await self._sync_locked(
                    connection_id,
                    budget_id,
                    sync_type,
                    started_at,
                    conn,
                    targets,
                    first_sync_ids,
                    is_first_sync,
                    window,
                    access_url,
                    feed_data,
                    requests,
                    run_batch_id,
                    oldest_hold,
                )
            finally:
                run_batch.__exit__(None, None, None)
        except _FetchFailed as failed:
            await self._bump_request_count(conn, requests)
            return await self._fail(
                connection_id, budget_id, sync_type, started_at, str(failed), window=failed.window
            )

    async def _sync_locked(
        self,
        connection_id: uuid.UUID,
        budget_id: uuid.UUID,
        sync_type: SyncType,
        started_at: datetime,
        conn: SimpleFINConnection,
        targets: list[Account],
        first_sync_ids: set[uuid.UUID],
        is_first_sync: bool,
        window: SyncWindow,
        access_url: str,
        feed_data: SimpleFINFeed,
        requests: Counter[SyncType],
        run_batch_id: uuid.UUID | None,
        oldest_hold: date | None,
    ) -> dict:
        since = window.start
        # Which bank accounts the feed actually offered, and which of our
        # links still resolve. Run before the loop because an orphaned link
        # explains every skip that follows it, and because a target that
        # matches nothing must not be reported as a clean sync.
        audit = self._audit_links(targets, feed_data)

        # An account sync asked for one id and the answer does not mention
        # it. The bank may have reissued the id — and the only way to find
        # the account under its new one is by name, across the whole feed,
        # which a filtered answer does not carry. So ask once more for
        # everything: an all-accounts request, charged to that quota. With
        # none left, the orphan is reported as it always was.
        if sync_type == "account" and audit.orphaned:
            whole = await self._fetch_again(
                conn, access_url, window, "global", requests, None, "relink lookup"
            )
            if whole is not None:
                feed_data = whole
                audit = self._audit_links(targets, feed_data)
        if audit.orphaned:
            logger.warning(
                "simplefin: %d account(s) have a bank link the feed no longer offers: %s",
                len(audit.orphaned),
                "; ".join(o.account_name for o in audit.orphaned),
            )

        # Heal what can be healed before importing, so one run both relinks
        # and catches up. Safe only because a re-linked account now adopts its
        # own history instead of duplicating it — without that, this would
        # automate the 277-duplicate failure across every account at once.
        relinked = await self._auto_relink(connection_id, targets, audit)
        if relinked:
            # The feed in hand was fetched for the days since the runs that
            # served this account nothing. A relinked account needs the full
            # window — the days the broken link missed are exactly what it is
            # owed — so ask again, once, before importing anything. One extra
            # request against the run's own quota, only on the run that heals
            # a link — and asked the way the run asks, so an account run names
            # the id the account was just relinked to. With no headroom left
            # the relink stands and the wider fetch waits for the next run,
            # whose window is the floor anyway (the stamp is gone).
            full = self._lookback_window(targets, is_first_sync, oldest_hold)
            if full.start < since:
                wider = await self._fetch_again(
                    conn,
                    access_url,
                    full,
                    sync_type,
                    requests,
                    self._account_filter(sync_type, targets),
                    "relink refetch",
                )
                if wider is not None:
                    window, since, feed_data = full, full.start, wider
            audit = self._audit_links(targets, feed_data)

        # Put the feed into IGAB's frame before ANY of it is read. A lender
        # reports a debt as a positive balance and a payment as a negative
        # amount; the matcher, the anchor, the drift check and the run record
        # all read these figures, so the flip happens once, here, or it
        # happens inconsistently in four places (services/simplefin_frame.py).
        feed_data, sign_frames = await normalise_feed(self.account_repo, targets, feed_data)

        txns_raw = feed_data.transactions
        # The feed's own ids per bank account. A row inside the window whose
        # id is missing here is one the bank has retired — the dedup ladder
        # offers such rows so they adopt the new id instead of being
        # duplicated (txn_filters.orphaned_link).
        feed_ids_by_account = self._feed_sync_ids_by_account(txns_raw)

        target_sf_ids = {a.simplefin_account_id for a in targets}
        tally = _Tally()
        by_sf_id = {a.simplefin_account_id: a for a in targets}
        prepared: list[tuple[Account, FeedRecord]] = []
        for t in txns_raw:
            acct_sf_id = t.get("account_id")
            if acct_sf_id not in target_sf_ids:
                tally.skips[SkipReason.FOREIGN_ACCOUNT] += 1
                continue
            account = by_sf_id.get(acct_sf_id)
            if account is None:
                tally.skips[SkipReason.ACCOUNT_NOT_FOUND] += 1
                continue
            prepared.append((account, _feed_record(t)))

        # Which first-sync accounts already have a past: rows dated before the
        # window. Asked before any feed row lands, so nothing this run writes
        # can count as the account's own history. Those accounts are never
        # anchored — see `domain.bank_balance.anchor_verdict`.
        prior_history = {
            account.id
            for account in targets
            if account.id in first_sync_ids
            and await self.txn_repo.has_rows_before(account.id, since.date())
        }

        # How a posting reaches the row it belongs to, in order:
        #   1. Same bank id — the identity path. Most banks keep the id from
        #      pending to posted, so this is the main road, and it involves no
        #      scoring: same amount clears in place; a different amount on a
        #      user-entered row goes to the review queue.
        #   2. New id, same amount — the exact-amount candidate ladder, which
        #      also sees PROVISIONALLY_LINKED rows for a posted record, and
        #      rows in the window whose bank id the feed no longer reports.
        #   3. New id, different amount — the stale-link pass after the loop,
        #      the only step that needs payee similarity.
        #
        # In passes of widening reach, because feed order is not evidence. A
        # record whose own twin is a day away must not lose it to a record
        # processed earlier that had no twin and reached out for the nearest
        # one — and having consumed it, sent the next record reaching further
        # still. So every record that can claim a row on its own day claims
        # first, then a day away, and only then may the rest look wider
        # (`settles_within`).
        since_date = since.date()
        postings_judged_from = self._postings_judged_from(judged_from(since), prepared)
        waiting: list[tuple[Account, FeedRecord]] = prepared
        for reach in MATCH_PASS_REACH:
            deferred: list[tuple[Account, FeedRecord]] = []
            for account, feed in waiting:
                feed_ids = feed_ids_by_account.get(account.simplefin_account_id or "", set())
                if not await self._post_feed_row(
                    budget_id,
                    account,
                    feed,
                    feed_ids,
                    since_date,
                    postings_judged_from.get(account.id),
                    tally,
                    reach=reach,
                ):
                    deferred.append((account, feed))
            waiting = deferred
        await self._rematch_posted_holds(tally)

        imported = tally.imported
        skips = tally.skips
        matched = tally.matched
        adopted = tally.adopted
        review_queued = tally.review_queued
        cleared = tally.cleared
        imported_by_account = tally.imported_by_account
        adopted_by_account = tally.adopted_by_account
        created_this_run = tally.created_this_run

        # After the loop: linked rows whose bank id the feed no longer carries
        # — see `_judge_absences` and `domain.bank_absence` for which rows are
        # judged and what happens to each.
        orphaned_ids = {o.account_id for o in audit.orphaned}
        absences, newly_queued = await self._judge_absences(
            budget_id,
            [a for a in targets if a.id not in orphaned_ids],
            feed_ids_by_account,
            judged_from(since),
            postings_judged_from,
            created_this_run,
        )
        review_queued += newly_queued
        removed_pending = sum(1 for a in absences if a.action == REMOVED)
        kept_unreported = sum(1 for a in absences if a.action == KEPT)

        # The bank's reported balance, kept every sync (the account page can
        # show drift against the ledger) — and, on an account's FIRST sync,
        # the opening anchor: the window is 90 days, so any balance older
        # than that never imports, and a ledger that is a bare sum of
        # imported rows starts thousands short on a carried-balance card.
        # One uncategorized "Starting Balance" row closes the gap: on a cash
        # account it lands in Ready to Assign, on a card it shows as
        # Uncovered — exactly where pre-history debt belongs. An account that
        # already had a past gets no anchor; the run says so instead.
        anchored = 0
        refusals: list[dict] = []
        anchors_skipped_for_history: list[str] = []
        for account in targets:
            reported = feed_data.balances.get(account.simplefin_account_id or "")
            if reported is None:
                continue
            await self.account_repo.update(
                account.id,
                simplefin_balance=reported,
                # Written together, always: a balance whose date came from an
                # earlier run would date this run's figure wrongly, and the
                # staleness rule reads the pair.
                simplefin_balance_date=feed_data.balance_dates.get(
                    account.simplefin_account_id or ""
                ),
            )
            if account.id in first_sync_ids:
                outcome = await self._anchor_opening_balance(
                    budget_id, account, reported, holds_prior_history=account.id in prior_history
                )
                if outcome.row is not None:
                    anchored += 1
                if outcome.refusal is not None:
                    refusals.append(refusal_record(account.id, account.name, outcome.refusal))
                if outcome.skipped_for_history is not None:
                    anchors_skipped_for_history.append(outcome.skipped_for_history)

        # Two legs of one movement arrive on two accounts with ordinary bank
        # payees and nothing linking them. Pair them now, while it is still
        # cheap — see domain/transfers.pair_legs for what each unpaired kind
        # costs. Runs last so every row this sync produced (anchors included)
        # is visible to it.
        paired, pairs_for_review = await self._pair_transfer_legs(
            budget_id, [txn for txn, _feed in created_this_run]
        )

        # Does the ledger now agree with the bank? Asked after every row is
        # in, and only of accounts the user reconciles — see
        # domain.bank_balance for why a mortgage's drift is not a fault.
        #
        # Deliberately measured AFTER the anchor, which makes a written
        # anchor's unexplained drift zero by construction (`anchor_ledger` is
        # the cleared ledger less exactly what drift already explains). That
        # is not the blind spot it looks like: the anchor is a legitimate
        # explanation of the gap — pre-window history a 90-day feed cannot
        # carry — and measuring before it would flag every first sync of an
        # account that had any. The gaps that are NOT explained are an anchor
        # that was refused, reported as its own fault above, and an account
        # skipped for its history, which this check is left free to report.
        drifts: list[tuple[Account, DriftExplanation]] = []
        ledger_cleared: dict[uuid.UUID, Decimal] = {}
        reported_on = [
            account
            for account in targets
            if feed_data.balances.get(account.simplefin_account_id or "") is not None
        ]
        explanations = await self.account_repo.drift_for(reported_on)
        for account in reported_on:
            explanation = explanations[account.id]
            if explanation is None:
                continue
            ledger_cleared[account.id] = explanation.ledger_cleared
            if drift_is_a_fault(explanation, reconciled=account.last_reconciled_at is not None):
                drifts.append((account, explanation))

        # Update per-account sync state — for the accounts this feed actually
        # served. An orphaned account keeps the stamp of the last run that
        # reached it, so the window a relink asks for starts there. Stamping
        # it anyway is how a relinked account came back with a window that
        # began after the days its broken link had missed.
        #
        # An account behind a `con.auth` keeps its stamp for the same reason
        # (`held_by_lapse`): ten degraded runs through a lapsed link each
        # stamped `now`, and the window after re-auth began a day after the
        # two rows the lapse had hidden. The next window is then measured
        # from the earlier of the stamp and the bank's own refresh time
        # (`window_anchor`), so a bridge frozen without any error holds it
        # back too.
        #
        # Which institution an account sits behind is remembered first
        # (`simplefin_conn_ref`), from this feed where it carries the account:
        # a later one-account run's feed carries only its own account, and
        # the lapse it reports must still find the others.
        for account in targets:
            ref = feed_data.account_connections.get(account.simplefin_account_id or "")
            if ref is not None and ref != account.simplefin_conn_ref:
                await self.account_repo.update(account.id, simplefin_conn_ref=ref)
                account.simplefin_conn_ref = ref
        now = datetime.now(UTC)
        lapsed = {e.connection_id for e in feed_data.errors if e.needs_auth}
        for account in targets:
            if account.id in orphaned_ids:
                continue
            if held_by_lapse(account.simplefin_conn_ref, lapsed):
                await self.account_repo.update(account.id, first_sync_complete=True)
                continue
            await self.account_repo.update(
                account.id, last_simplefin_sync_at=now, first_sync_complete=True
            )

        await self._bump_request_count(conn, requests)
        # A run that could not reach an account, or that the bridge reported
        # errors for, is not a clean sync — and `last_sync_error` is the one
        # field the settings panel already renders in full. Clearing it on a
        # degraded run is how a broken link stayed invisible for nine days.
        refused_anchors = [refusal_text(r) for r in refusals]
        fault = _fault_summary(audit, feed_data.errors, drifts, refused_anchors)
        await self.repo.update(
            connection_id,
            last_sync_at=now,
            last_sync_error=fault,
            last_sync_error_at=datetime.now(UTC) if fault else None,
        )

        skipped = sum(skips.values())
        bank_errors = _bank_error_records(
            feed_data, await self.account_repo.get_syncing_for_connection(connection_id)
        )
        await self._record_run(
            connection_id=connection_id,
            budget_id=budget_id,
            sync_type=sync_type,
            window=window,
            started_at=started_at,
            targets=targets,
            feed=feed_data,
            audit=audit,
            bank_errors=bank_errors,
            imported_by_account=imported_by_account,
            adopted_by_account=adopted_by_account,
            ledger_cleared=ledger_cleared,
            drifts=drifts,
            refusals=refusals,
            anchors_skipped_for_history=anchors_skipped_for_history,
            fault=fault,
            change_batch_id=run_batch_id,
            counts={
                "feed_txn_count": len(txns_raw),
                "imported": imported,
                "skipped": skipped,
                "matched": matched,
                "adopted": adopted,
                "cleared": cleared,
                "review_queued": review_queued,
                "removed_pending": removed_pending,
                "anchored": anchored,
            },
            no_longer_reported=[a.to_record() for a in absences],
            skip_reasons={r.value: n for r, n in skips.items()},
        )
        logger.info(
            "simplefin: sync %s connection=%s window_start=%s feed_rows=%d "
            "imported=%d adopted=%d matched=%d cleared=%d skipped=%d (%s)",
            sync_type,
            connection_id,
            since.date() if since else "none",
            len(txns_raw),
            imported,
            adopted,
            matched,
            cleared,
            skipped,
            ", ".join(f"{r.value}={n}" for r, n in sorted(skips.items())) or "none",
        )

        rate_status = await self._fresh_rate_status(connection_id)
        return {
            "imported": imported,
            "skipped": skipped,
            "skip_reasons": {r.value: n for r, n in skips.items()},
            "matched": matched,
            "adopted": adopted,
            "review_queued": review_queued,
            "cleared": cleared,
            "removed_pending": removed_pending,
            "kept_unreported": kept_unreported,
            "anchored": anchored,
            "refused_anchors": refused_anchors,
            "anchors_skipped_for_history": anchors_skipped_for_history,
            "paired": paired,
            "pairs_for_review": pairs_for_review,
            "orphaned_links": _orphan_records(audit),
            "bank_errors": bank_errors,
            "balance_drift": _drift_records(drifts),
            **rate_status,
        }

    async def _post_feed_row(
        self,
        budget_id: uuid.UUID,
        account: Account,
        feed: FeedRecord,
        feed_ids: set[str],
        since_date: date,
        postings_judged_from: date | None,
        tally: _Tally,
        *,
        reach: int | None,
    ) -> bool:
        """Post one feed record. Returns False when the record could not be
        settled within `reach` days — the caller brings it back in the next
        pass, which reaches wider (`MATCH_PASS_REACH`; None settles all).

        Nothing is written or consumed for a deferred record.
        """
        if feed.sync_id is not None:
            existing = await self.txn_repo.find_by_sync_id(account.id, feed.sync_id)
            if existing is None and await self.txn_repo.was_deleted_by_user(
                account.id, feed.sync_id
            ):
                # The person removed this one. A bank that keeps reporting
                # it is not evidence they changed their mind; the row used to
                # come back on the next run, every run.
                tally.skips[SkipReason.DELETED_BY_USER] += 1
                return True
            if existing is not None:
                tally.consumed_ids.add(existing.id)
                outcome = await self.txn_service.apply_bank_posting(existing, feed, confirmed=False)
                if isinstance(outcome, Review):
                    if self.matching_service is None:
                        # Nowhere to queue the question — leave the row as
                        # it is rather than write a duplicate nobody will be
                        # asked about.
                        tally.skips[SkipReason.NO_MATCHER] += 1
                        return True
                    new_txn = await self._import_for_review(budget_id, account, feed, existing)
                    if new_txn is None:
                        tally.skips[SkipReason.REVIEW_IMPORT_DUPLICATE] += 1
                    else:
                        tally.consumed_ids.add(new_txn.id)
                        tally.created_this_run.append((new_txn, feed))
                        tally.imported += 1
                        tally.imported_by_account[account.id] += 1
                        tally.review_queued += 1
                elif "cleared" in outcome.updates:
                    tally.cleared += 1
                    tally.posted_holds.append(existing)
                else:
                    # Provenance may have been refreshed; the row's state did
                    # not change.
                    tally.skips[SkipReason.ALREADY_POSTED] += 1
                return True

        # Dedup against rows that lack a bank link (YNAB imports, manual
        # entries, CSV imports); for a posted record, rows whose link is to a
        # pending record the bank may have re-identified; and rows inside the
        # window whose bank id the feed no longer reports.
        candidates = await self.txn_repo.find_existing_match_candidates(
            account.id,
            feed.amount,
            feed.date,
            date_window_days=DEDUP_DATE_WINDOW_DAYS,
            exclude_ids=tally.consumed_ids,
            include_provisional=feed.posted,
            orphaned_feed_sync_ids=feed_ids,
            orphaned_since=since_date,
        )
        rows = {txn.id: txn for txn, _ in candidates}
        decision = decide_match(
            feed.payee,
            feed.date,
            feed.posted,
            [MatchCandidate.from_row(txn, payee_name) for txn, payee_name in candidates],
        )
        if not settles_within(decision, reach):
            return False
        candidate = rows.get(decision.candidate_id) if decision.candidate_id else None

        if decision.action == "auto" and candidate is not None:
            best_match = candidate
            # A candidate that already carries a (now retired) bank id is
            # being re-identified, not cleared: `posting_updates` writes the
            # new `sync_id` as provenance, which a reconciled row accepts
            # because reconciliation locks only amount, date, cleared and
            # account. Its category, payee and memo survive.
            #
            # Adopted, not matched, when the row it claims had already posted
            # under the retired id. A posted record claiming the row that
            # held its own *pending* id is the ordinary re-identification the
            # ladder has always done — a match.
            was_adopted = best_match.sync_id is not None and best_match.cleared in (
                "cleared",
                "reconciled",
            )
            outcome = await self.txn_service.apply_bank_posting(best_match, feed, confirmed=False)
            if isinstance(outcome, Review):
                # Candidates share the feed's exact amount, so this cannot
                # happen today. If it ever does, the review queue is the
                # honest fallback — never a silent row beside a linked one.
                decision = MatchDecision("review", best_match.id, decision.score, decision.days)
            else:
                if "cleared" in outcome.updates:
                    tally.cleared += 1
                tally.consumed_ids.add(best_match.id)
                if was_adopted:
                    tally.adopted += 1
                    tally.adopted_by_account[account.id] += 1
                else:
                    tally.matched += 1
                return True

        new_txn = await self._import_feed_row(budget_id, account, feed)
        if new_txn is None:
            tally.skips[SkipReason.DUPLICATE_SYNC_ID] += 1
            return True
        tally.consumed_ids.add(new_txn.id)
        tally.created_this_run.append((new_txn, feed))
        if decision.action == "review" and candidate is not None:
            retired = candidate.sync_id is not None and candidate.sync_id not in feed_ids
            if retired and candidate.cleared in ("cleared", "reconciled"):
                # The bank has retired this row's id, so the row gives it up
                # and the pair can be answered: holding it, each row would
                # answer to a bank id of its own and the merge would refuse
                # them. A hold's link is `_judge_absences`' to settle.
                #
                # Only where absence is evidence. A window that opens at 14:00
                # leaves out what posted at noon, and a row that lost a live
                # id there was open to the wide date window of a typed row: the
                # next purchase like it was folded in and never imported.
                retired = (
                    postings_judged_from is not None
                    and (candidate.bank_posted_date or candidate.date) >= postings_judged_from
                )
                if retired:
                    await self.txn_service.release_bank_link(candidate)
            # An id the feed still reports, or was not asked about, is another
            # transaction's.
            if self.matching_service is not None and (retired or candidate.sync_id is None):
                await self.matching_service.match_repo.create(
                    synced_transaction_id=new_txn.id,
                    manual_transaction_id=candidate.id,
                    confidence_score=decision.score,
                )
                # One review claim per candidate per run: a second identical
                # feed row must queue against a different existing row, or
                # import clean.
                tally.consumed_ids.add(candidate.id)
                tally.review_queued += 1
        tally.imported += 1
        tally.imported_by_account[account.id] += 1
        return True

    async def _rematch_posted_holds(self, tally: _Tally) -> None:
        """Ask the ladder again for each hold that posted under its own id.

        The identity path involves no scoring: the row is the record. But
        posting is what the ladder was waiting for, in two ways:

        - **the amount moved.** The ladder only compares rows of one amount.
          A restaurant hold of 40.00 was never compared with the 48.00 the
          person typed with the tip on, and once posted at 48.00 the two sat
          side by side for good;
        - **the amount stood.** A hold's amount is provisional, so the ladder
          only ever asks about one. A card payment entered by hand was queued
          as a question beside its hold, and stayed one after the bank had
          posted exactly what the person wrote.

        After the passes, so every feed record has made its own claim first
        and what this reaches for is only what the run left unclaimed.
        """
        if self.matching_service is None:
            return
        for row in tally.posted_holds:
            bank_row = await self.txn_repo.get(row.id)
            if bank_row is None or bank_row.is_deleted:
                continue
            outcome = await self.matching_service.match_bank_row(
                bank_row, exclude_ids=tally.consumed_ids, source="system"
            )
            if outcome is None:
                continue
            tally.consumed_ids.add(outcome.entered_id)
            if outcome.action == "merged":
                tally.matched += 1
            else:
                tally.review_queued += 1

    async def _claim(
        self,
        conn: SimpleFINConnection,
        candidates: list[Account],
        feed: SimpleFINFeed,
        siblings: list[SimpleFINConnection],
    ) -> list[Account]:
        """This run's accounts, out of the ones it might have been about.

        The connection's own always. One that names no connection is settled
        by the feed: offered, it is this connection's from now on, and the
        account says so. Not offered, it belongs to some other connection of
        the budget and is left for that one's run — except on the budget's
        OLDEST connection, which keeps it as a target so it is still audited.
        An account no connection offers is a broken link, and dropping it
        from every run would report nothing at all; kept on one, it is
        reported once, as an orphan, with whatever replacement that feed
        suggests. It is never relinked by itself — see `_auto_relink`.
        """
        offered = (
            set(feed.account_names)
            | set(feed.balances)
            | {t["account_id"] for t in feed.transactions if t.get("account_id")}
        )
        oldest = bool(siblings) and siblings[0].id == conn.id
        targets: list[Account] = []
        for account in candidates:
            if account.simplefin_connection_id == conn.id:
                targets.append(account)
            elif account.simplefin_account_id in offered:
                # Routing, not a decision of the person's: not in the change
                # log, like the other sync bookkeeping on an account.
                await self.account_repo.update(account.id, simplefin_connection_id=conn.id)
                account.simplefin_connection_id = conn.id
                targets.append(account)
            elif oldest:
                targets.append(account)
        return targets

    async def _auto_relink(
        self, connection_id: uuid.UUID, targets: list[Account], audit: LinkAudit
    ) -> list[str]:
        """Repoint an orphaned account at the bank account carrying its own name.

        Only an exact name match, and only when exactly one unclaimed account
        has it. A similar name is not evidence: two of one person's brokerage
        accounts score 0.95 against each other, and a wrong relink files one
        account's transactions into another — the worst thing this app can do.
        Anything less certain waits for a person, who gets the suggestion
        prefilled.

        Only this connection's own accounts. One that names no connection may
        be another bank's entirely, and two banks each calling an account
        "Checking" is an exact name match that means nothing.

        Recorded like a manual relink, so it undoes with Cmd+Z and appears in
        the change log as something that happened rather than something that
        was always true.
        """
        if not audit.orphaned:
            return []
        if not await self._auto_relink_enabled():
            return []

        by_id = {a.id: a for a in targets}
        relinked: list[str] = []
        for orphan in audit.orphaned:
            if not orphan.suggestion_is_exact or not orphan.suggested_feed_id:
                continue
            account = by_id.get(orphan.account_id)
            if account is None or account.simplefin_connection_id != connection_id:
                continue
            before = snapshot("account", account)
            # The stamp goes too, like the link endpoint's: the window this
            # account is owed starts at the floor, not at the last run that
            # served it nothing.
            updated = await self.account_repo.update(
                account.id,
                simplefin_account_id=orphan.suggested_feed_id,
                simplefin_account_name=orphan.suggested_feed_name,
                last_simplefin_sync_at=None,
            )
            after = snapshot("account", updated)
            if snapshots_match(after, before):
                await self.txn_service.changes.record(
                    budget_id=updated.budget_id,
                    entity_type="account",
                    entity_id=updated.id,
                    action="update",
                    before=before,
                    after=after,
                )
            # `targets` is read again below for the id set and the per-account
            # log rows, so the in-memory row has to move with the database.
            account.simplefin_account_id = orphan.suggested_feed_id
            account.simplefin_account_name = orphan.suggested_feed_name
            account.last_simplefin_sync_at = None
            relinked.append(orphan.account_name)
            logger.warning(
                "simplefin: relinked %r to %r — the bank reissued its account id",
                orphan.account_name,
                orphan.suggested_feed_name,
            )
        return relinked

    async def _auto_relink_enabled(self) -> bool:
        from igab.repositories.settings_repo import SettingsRepository
        from igab.services.settings_service import SettingsService

        raw = await SettingsService(SettingsRepository(self.session)).get("simplefin_auto_relink")
        return (raw or "true").strip().lower() not in ("false", "0", "no", "off")

    async def _record_run(
        self,
        *,
        connection_id: uuid.UUID,
        budget_id: uuid.UUID,
        sync_type: SyncType,
        window: SyncWindow,
        started_at: datetime,
        targets: list[Account],
        feed: SimpleFINFeed,
        audit: LinkAudit,
        bank_errors: list[dict],
        imported_by_account: Counter[uuid.UUID],
        adopted_by_account: Counter[uuid.UUID],
        ledger_cleared: dict[uuid.UUID, Decimal],
        drifts: list[tuple[Account, DriftExplanation]],
        refusals: list[dict],
        anchors_skipped_for_history: list[str],
        fault: str | None,
        change_batch_id: uuid.UUID | None,
        counts: dict[str, int],
        skip_reasons: dict[str, int],
        no_longer_reported: list[dict],
    ) -> None:
        """Leave a record of what this run did.

        Written in the sync's own transaction: the counts are only true if the
        rows they describe were committed, and a run that rolls back should
        take its own record with it. That is the opposite trade from
        `ai/call_log.py`, whose whole point is surviving a failed request —
        the failure paths here record themselves separately, before returning.
        """
        orphaned_ids = {o.account_id for o in audit.orphaned}
        per_account = []
        for account in targets:
            rows = [
                t for t in feed.transactions if t.get("account_id") == account.simplefin_account_id
            ]
            dates = sorted(d for d in (_feed_record(t).date for t in rows) if d is not None)
            per_account.append(
                {
                    "account_id": account.id,
                    "account_name": account.name,
                    "simplefin_account_id": account.simplefin_account_id,
                    "feed_txn_count": len(rows),
                    "feed_oldest_date": dates[0] if dates else None,
                    "feed_newest_date": dates[-1] if dates else None,
                    "imported": imported_by_account[account.id],
                    "adopted": adopted_by_account[account.id],
                    "reidentified": adopted_by_account[account.id] > 0,
                    "orphaned": account.id in orphaned_ids,
                    "bank_balance": feed.balances.get(account.simplefin_account_id or ""),
                    "ledger_cleared_balance": ledger_cleared.get(account.id),
                    # Every account, tracking included, with no reconciled
                    # gate: `drift_is_a_fault` is the alarm and is right to
                    # stay narrow, but an inverted mortgage sat at a
                    # seven-figure error with nothing recording that its two
                    # balances had ever disagreed.
                    "balance_agrees": _balances_agree(
                        feed.balances.get(account.simplefin_account_id or ""),
                        ledger_cleared.get(account.id),
                    ),
                }
            )

        await SyncRunRepository(self.session).create(
            connection_id=connection_id,
            budget_id=budget_id,
            trigger="account" if sync_type == "account" else "global",
            status="degraded" if fault else "ok",
            window_start=window.start,
            window_end=window.end,
            duration_ms=int((datetime.now(UTC) - started_at).total_seconds() * 1000),
            error=fault,
            bank_errors=bank_errors,
            orphaned_links=_orphan_records(audit),
            balance_drift=_drift_records(drifts),
            refused_anchors=refusals,
            anchors_skipped_for_history=list(anchors_skipped_for_history),
            change_batch_id=change_batch_id,
            skip_reasons=skip_reasons,
            no_longer_reported=no_longer_reported,
            accounts=per_account,
            **counts,
        )

    def _audit_links(self, targets: list[Account], feed: SimpleFINFeed) -> LinkAudit:
        """Which of this run's bank links still resolve against the feed."""
        counts: Counter[str] = Counter(
            t["account_id"] for t in feed.transactions if t.get("account_id")
        )
        # Every account the response mentioned, whether or not it had rows —
        # an account with no activity is still claimed, not orphaned.
        feed_ids = set(feed.account_names) | set(feed.balances) | set(counts)
        return audit_links(
            needs_auth=any(e.needs_auth for e in feed.errors),
            linked=[
                LinkedAccount(
                    id=a.id,
                    name=a.name,
                    simplefin_account_id=a.simplefin_account_id,
                    simplefin_account_name=a.simplefin_account_name,
                )
                for a in targets
                if a.simplefin_account_id
            ],
            feed=[
                FeedAccount(id=fid, name=feed.account_names.get(fid), txn_count=counts.get(fid, 0))
                for fid in sorted(feed_ids)
            ],
        )

    @staticmethod
    def _feed_sync_ids_by_account(txns_raw: list[dict]) -> dict[str, set[str]]:
        """The bank ids the feed reported, grouped by its own account id."""
        by_account: dict[str, set[str]] = {}
        for t in txns_raw:
            acct = t.get("account_id")
            sync_id = (t.get("id") or "").strip()
            if acct and sync_id:
                by_account.setdefault(acct, set()).add(sync_id)
        return by_account

    async def _pair_transfer_legs(
        self, budget_id: uuid.UUID, created: list[Transaction]
    ) -> tuple[int, int]:
        """Link the two sides of every movement this sync can be sure about.

        Returns `(linked, left_for_review)`. The decision is
        `domain/transfers.pair_legs`, which is pure and tested without a
        database; this method is the wiring — fetch the window, say which
        categories were this run's own guesses, write the links.

        The window is the created rows' own date span widened by
        `DATE_WINDOW_DAYS` on both sides, because banks post the two sides of
        one movement days apart and the far leg is often already in the ledger
        from an earlier run.

        A category on a row this sync created came from auto-categorization
        moments ago — a guess, clearable to make a correct link. Any other
        category is a person's, and the pair goes to review instead; the
        Accounts page's hygiene findings are where those surface.
        """
        if not created:
            return 0, 0
        span_start = min(t.date for t in created) - timedelta(days=DATE_WINDOW_DAYS)
        span_end = max(t.date for t in created) + timedelta(days=DATE_WINDOW_DAYS)
        rows = await self.txn_repo.list_pairable_legs(budget_id, since=span_start, until=span_end)
        if not rows:
            return 0, 0

        all_accounts = await self.account_repo.get_all(budget_id, include_closed=True)
        accounts = {a.id: a for a in all_accounts}
        guesses = {t.id for t in created}
        legs = [
            PairableLeg(
                id=row.id,
                account_id=row.account_id,
                on_budget=accounts[row.account_id].on_budget,
                date=row.date,
                amount=row.amount,
                categorized=row.category_id is not None,
                category_is_a_guess=row.id in guesses,
            )
            for row in rows
            if row.account_id in accounts
        ]
        confident, review = pair_legs(legs, window_days=DATE_WINDOW_DAYS)

        by_id = {row.id: row for row in rows}
        for pair in confident:
            await self.txn_service.link_legs(
                budget_id,
                by_id[pair.outflow_id],
                by_id[pair.inflow_id],
                clear_categories=pair.clears_categories,
            )
        return len(confident), len(review)

    async def _anchor_opening_balance(
        self,
        budget_id: uuid.UUID,
        account: Account,
        reported: Decimal,
        *,
        holds_prior_history: bool,
    ) -> _AnchorOutcome:
        """One row that makes the ledger equal what the bank says — first
        sync only, and only for an account with no past here.

        The fetch window is 90 days and later syncs never reach further
        back, so everything older lives only in the reported balance. Dated
        the day before the oldest imported row (history genuinely starts
        there) and uncategorized on purpose — the reconciliation
        adjustment's rule: on a cash account the gap belongs in Ready to
        Assign, on a card it is pre-history debt and shows as Uncovered.
        Through the service, so it is change-logged and undoable.

        Cleared, not reconciled. It used to be written reconciled, which made
        it undeletable — and the one time it was wrong (sized against
        duplicates queued for review) the person could neither remove it nor
        see why it was there. The bank is its source, which is what cleared
        means; reconciled is the person's own sign-off, and theirs to give.

        Measured on `txn_filters.anchor_ledger`, the same cleared ledger the
        drift check reads less the slices drift already explains, so a
        written anchor leaves nothing unexplained behind it.

        At most one of the outcome's fields is set; none means the ledger
        already agreed, the ordinary no-op. A refusal is a gap this row would
        have written that does not have the shape of pre-window history; it
        is reported rather than written, because the drift check that would
        otherwise catch it is disarmed by this very row. A skip for history
        is reported too, informationally, and leaves the drift check armed.
        """
        ledger = await self.account_repo.get_anchor_ledger(account.id, today_utc())
        verdict = anchor_verdict(
            reported,
            ledger,
            is_liability=account.classification == LIABILITY_CLASSIFICATION,
            holds_prior_history=holds_prior_history,
        )
        if verdict.refused:
            logger.warning(
                "simplefin: refusing an opening balance of %s on %s (bank %s, ledger %s)",
                verdict.gap,
                account.name,
                reported,
                ledger,
            )
            return _AnchorOutcome(
                refusal=describe_refused_anchor(account.name, verdict, reported, ledger)
            )
        if verdict.skipped_for_history:
            return _AnchorOutcome(skipped_for_history=describe_skipped_anchor(account.name))
        if not verdict.should_write:
            return _AnchorOutcome()
        gap = verdict.gap
        oldest = await self.txn_repo.get_oldest_cleared_date_for_account(account.id)
        anchor_date = oldest - timedelta(days=1) if oldest is not None else today_utc()
        created = await self.txn_service.create(
            budget_id,
            TransactionCreate(
                account_id=account.id,
                date=anchor_date,
                amount=gap,
                payee_name=STARTING_BALANCE_PAYEE,
                category_id=None,
                memo="Anchors this account to the balance your bank reported",
                cleared="cleared",
                approved=True,
                auto_categorize=False,
            ),
        )
        return _AnchorOutcome(row=created)

    async def _import_feed_row(
        self, budget_id: uuid.UUID, account: Account, feed: FeedRecord
    ) -> Transaction | None:
        """Write a feed record as a new row, or None when its identity already
        exists (the partial unique index on (account_id, sync_id)).

        Rows dated before `account.budget_start_date` arrive uncategorized.
        The bank hands over whatever history it kept, and history from before
        an account joined the budget is opening position: every guess made
        there lands in an envelope that was never funded for it, so the grid
        fills with red for money spent before the budget existed. A card
        carried in with three months of history is the case this exists for —
        that debt belongs in the card's Uncovered, paid down by assigning to
        the card. `NEEDS_CATEGORY` then leaves those rows alone rather than
        asking about them forever, and anyone who wants one in their reports
        can still file it by hand.
        """
        before_start = (
            account.budget_start_date is not None and feed.date < account.budget_start_date
        )
        try:
            # Savepoint so a duplicate-identity IntegrityError skips this row
            # without poisoning the session.
            async with self.session.begin_nested():
                return await self.txn_service.create(
                    budget_id,
                    TransactionCreate(
                        account_id=account.id,
                        date=feed.date,
                        amount=feed.amount,
                        payee_name=feed.payee or "",
                        import_description=feed.description,
                        sync_id=feed.sync_id,
                        sync_source="simplefin",
                        cleared="cleared" if feed.posted else "pending",
                        approved=False,
                        bank_posted_date=feed.date if feed.posted else None,
                        bank_amount=feed.amount,
                        bank_payee=feed.payee,
                        auto_categorize=not before_start,
                    ),
                )
        except IntegrityError:
            return None

    async def _import_for_review(
        self, budget_id: uuid.UUID, account: Account, feed: FeedRecord, existing: Transaction
    ) -> Transaction | None:
        """The bank posted a different amount against a row the user entered.

        Never applied silently. The user's row gives up the bank id, the
        posted record becomes its own row carrying it, and the pair is queued
        for review: accepting merges them with the bank's amount (see
        TransactionService.merge), rejecting keeps both.
        """
        await self.txn_service.release_bank_link(existing)
        new_txn = await self._import_feed_row(budget_id, account, feed)
        if new_txn is not None and self.matching_service is not None:
            await self.matching_service.match_repo.create(
                synced_transaction_id=new_txn.id,
                manual_transaction_id=existing.id,
                confidence_score=await self._review_confidence(feed, existing),
            )
        return new_txn

    async def _review_confidence(self, feed: FeedRecord, row: Transaction) -> float:
        """The ladder's own score for a pair queued outside it, so the modal's
        confidence bar means the same thing whichever path queued it."""
        payee_name = None
        if self.matching_service is not None and row.payee_id:
            payee = await self.matching_service.payee_repo.get(row.payee_id)
            if payee is not None:
                payee_name = payee.name
        candidate = MatchCandidate.from_row(row, payee_name)
        return dedup_score(
            dedup_payee_score(candidate.payee_strings, feed.payee),
            feed.date,
            candidate.comparable_date,
        )

    @staticmethod
    def _postings_judged_from(
        window_day: date, feed: list[tuple[Account, FeedRecord]]
    ) -> dict[uuid.UUID, date]:
        """Per account, the first day a posted row's absence from the feed is
        evidence that the bank dropped its id. An account whose feed carried no
        posting is not in the answer: it proves nothing.

        Not before the first day the window covered whole (`judged_from`), nor
        before the oldest posting that came: a bank may keep less history than
        the window asks for, and a window widened to reach an old hold would
        otherwise call every posted row behind the bank's horizon missing.
        """
        oldest: dict[uuid.UUID, date] = {}
        for account, record in feed:
            if record.posted:
                oldest[account.id] = min(oldest.get(account.id, record.date), record.date)
        return {account_id: max(window_day, day) for account_id, day in oldest.items()}

    async def _judge_absences(
        self,
        budget_id: uuid.UUID,
        served: list[Account],
        reported_by_account: dict[str, set[str]],
        judged_from_day: date,
        postings_judged_from: dict[uuid.UUID, date],
        created_this_run: list[tuple[Transaction, FeedRecord]],
    ) -> tuple[list[Absence], int]:
        """Act on the linked rows whose bank id the feed no longer carries,
        and say which rows they were. Returns the entries for the run record
        and how many review pairs it queued.

        Judged only where absence is evidence:

        - **Inside the days the feed covered** (`judged_from`). The window
          reaches back to the oldest row linked to a hold (`live_window`), so
          a hold older than an hourly run's few days is still asked about —
          it used to be skipped by every run after the one that wrote it.
        - **Per account, only when that account's feed carried rows.** An
          orphaned account is never passed in (every id it holds looks
          vanished; this pass once deleted its pending rows hourly), and an
          account the bank answered with nothing proves as little as an empty
          feed does. The gate used to be the whole feed's: one busy checking
          account licensed judging a quiet card against no rows at all.
        - **Against that account's own ids**, not the connection's.
        - **A posted row, only back to the oldest posting the account's feed
          carried** (`_postings_judged_from`). A hold is not bounded so: the
          bank reports what is still pending whatever its date, which is what
          the window widening relies on.

        What each kind of row gets is `domain.bank_absence`'s rule; this only
        applies it. A posted row stays missing on every run while the window
        covers it, so it is recorded the first time and then not again until
        its id comes back (`unreported_postings`).
        """
        absences: list[Absence] = []
        queued = 0
        prior = await SyncRunRepository(self.session).recent_absences(budget_id)
        still_missing = unreported_postings(prior)
        for account in served:
            reported = reported_by_account.get(account.simplefin_account_id or "", set())
            if not reported:
                continue

            # A pending row the sync itself created: the bank dropped the
            # auth, or re-identified it at posting with a changed amount (a
            # same-amount re-id was absorbed in the loop). Removed through the
            # change log, so a category or memo the user put on it comes back
            # with Restore.
            for stale in await self.txn_repo.find_stale_pending_synced(
                account.id, "simplefin", judged_from_day, reported
            ):
                absences.append(await self._absence(stale, HOLD))
                await self.txn_service.delete(budget_id, stale.id, source="system")

            # A user row linked to a pending record that vanished can never
            # clear through that link. Unlink it, and if a posted row this run
            # created looks like the same purchase, offer the pair for review
            # — the amounts differ by construction. Without a pair to review
            # the person is told instead: a hold that never cleared is a row
            # typed in for money that never left.
            fresh = [
                (txn, f) for txn, f in created_this_run if txn.account_id == account.id and f.posted
            ]
            for row in await self.txn_repo.find_stale_provisional_links(
                account.id, "simplefin", judged_from_day, reported
            ):
                entry = await self._absence(row, LINKED_TO_HOLD)
                await self.txn_service.release_bank_link(row)
                if (
                    self.matching_service is not None
                    and fresh
                    and await self._queue_reidentified_review(row, fresh)
                ):
                    queued += 1
                    continue
                absences.append(entry)

            covered = postings_judged_from.get(account.id)
            for row in (
                await self.txn_repo.find_unreported_postings(
                    account.id, "simplefin", covered, reported
                )
                if covered is not None
                else []
            ):
                if row.id not in still_missing:
                    absences.append(await self._absence(row, POSTED))
            back = {
                e.transaction_id: e
                for e in prior
                if e.transaction_id in still_missing
                and e.account_id == account.id
                and e.sync_id in reported
            }
            absences.extend(replace(e, action=REPORTED_AGAIN) for e in back.values())
        return absences, queued

    async def _absence(self, row: Transaction, kind: str) -> Absence:
        """The run's record of one row it found missing — read before the
        row is touched, because removing or unlinking it gives the id up."""
        payee: str | None = None
        if row.payee_id is not None:
            payee = await self.session.scalar(select(Payee.name).where(Payee.id == row.payee_id))
        return Absence(
            transaction_id=row.id,
            account_id=row.account_id,
            date=row.date,
            payee=payee or row.bank_payee or row.import_description,
            amount=row.amount,
            sync_id=row.sync_id,
            kind=kind,
            action=action_for(kind),
        )

    async def _queue_reidentified_review(
        self, row: Transaction, fresh: list[tuple[Transaction, FeedRecord]]
    ) -> bool:
        """Offer a posted row this run created as the re-identified posting of
        a user row whose pending link vanished. Scored on the best of the
        row's payee strings — the user's payee and the bank's own pending
        strings — because a bank's posted descriptor usually matches its
        pending one even when the user renamed the payee."""
        assert self.matching_service is not None
        payee_name: str | None = None
        if row.payee_id:
            payee = await self.matching_service.payee_repo.get(row.payee_id)
            payee_name = payee.name if payee is not None else None
        candidate = MatchCandidate.from_row(row, payee_name)
        # A provisional link has no bank posting date by definition
        # (txn_filters.PROVISIONALLY_LINKED), so this is the row's own date.
        against = candidate.comparable_date

        best: tuple[float, Transaction] | None = None
        for txn, feed in fresh:
            if txn.id == row.id or abs((feed.date - against).days) > DEDUP_TIGHT_DATE_DAYS:
                continue
            similarity = dedup_payee_score(candidate.payee_strings, feed.payee)
            score = dedup_score(similarity, feed.date, against)
            if score >= STALE_LINK_REVIEW_THRESHOLD and (best is None or score > best[0]):
                best = (score, txn)
        if best is None:
            return False
        score, synced = best
        if await self.matching_service.match_repo.exists_for_pair(synced.id, row.id):
            return False
        await self.matching_service.match_repo.create(
            synced_transaction_id=synced.id,
            manual_transaction_id=row.id,
            confidence_score=score,
        )
        return True

    async def _fresh_rate_status(self, connection_id: uuid.UUID) -> dict:
        conn = await self.repo.get(connection_id)
        if conn is None:
            return {}
        return self.get_rate_limit_status(conn)


def _next_midnight_utc() -> str:
    now = datetime.now(UTC)
    midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight.isoformat()
