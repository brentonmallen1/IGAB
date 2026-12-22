import uuid
from datetime import date, datetime
from decimal import Decimal

from pydantic import computed_field, field_validator

from igab.api.v1.schemas.base import ApiModel
from igab.domain.sync_attention import is_auth_error, refusal_text
from igab.integrations.simplefin.limits import GLOBAL_DAILY_LIMIT


class SimpleFINSetupRequest(ApiModel):
    setup_token: str


class SimpleFINConfigResponse(ApiModel):
    """Whether this server can store bank credentials at all.

    The client cannot work this out — the encryption key is server-side env —
    so it asks before offering the setup form. All three fields are required:
    a path that forgets one must raise, not report a misconfigured server as
    ready and let the user spend a single-use token finding out.

    ``generate_key_command`` is served rather than written into the frontend so
    the recipe lives in exactly one place (``simplefin.encryption``), beside
    the check that decides whether a key is acceptable.
    """

    configured: bool
    problem: str | None
    generate_key_command: str


class SimpleFINUpdateRequest(ApiModel):
    sync_enabled: bool | None = None
    #: UTC hours (0-23) to sync at; an empty list is "never". Omitted means
    #: "leave the schedule alone" — the route drops None fields.
    sync_hours: list[int] | None = None

    @field_validator("sync_hours")
    @classmethod
    def _canonical_hours(cls, hours: list[int] | None) -> list[int] | None:
        """Sorted, deduplicated, in range, and within the daily budget.

        The cap is IGAB's own all-accounts budget (`simplefin.limits`) rather
        than a number picked here: a scheduled run asks for every account, so
        a 13th would only queue a request the service refuses, and the error
        should say so at the moment it is set rather than silently at 3am.
        Nor would it buy anything — the bridge refreshes from the bank about
        once a day.
        """
        if hours is None:
            return None
        if any(h < 0 or h > 23 for h in hours):
            raise ValueError("sync hours must be between 0 and 23")
        unique = sorted(set(hours))
        if len(unique) > GLOBAL_DAILY_LIMIT:
            raise ValueError(
                f"at most {GLOBAL_DAILY_LIMIT} syncs a day — that is IGAB's daily "
                "limit of all-accounts requests to SimpleFIN"
            )
        return unique


class SimpleFINConnectionResponse(ApiModel):
    id: uuid.UUID
    #: The budget it serves. Every member of it may sync through it.
    budget_id: uuid.UUID
    #: Who connected it. Null once that account is gone.
    user_id: uuid.UUID | None
    #: Whether the person asking may remove it or list the bank's accounts
    #: through it (`budget_membership.may_manage_connection`). Required: the
    #: server refuses those two for anyone else, and a response that forgot
    #: to say so would offer buttons that answer 403.
    can_manage: bool
    last_sync_at: datetime | None
    sync_enabled: bool
    sync_hours: list[int]
    global_requests_today: int
    account_requests_today: int
    last_sync_error: str | None
    last_sync_error_at: datetime | None
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class LinkSimpleFINRequest(ApiModel):
    simplefin_account_id: str
    simplefin_account_name: str | None = None
    #: The connection the bank account was listed from. The account records
    #: it, so a later sync of this account asks that connection and no other.
    connection_id: uuid.UUID


class OrphanedLinkInfo(ApiModel):
    """An account whose bank link the feed no longer offers.

    Carries its own suggested replacement so the UI can offer a one-click
    relink rather than making the user match bank strings by eye.
    """

    account_id: uuid.UUID
    account_name: str
    stored_simplefin_id: str
    suggested_feed_id: str | None = None
    suggested_feed_name: str | None = None
    #: The bridge reported an institution needing re-authentication in the
    #: same response and offered no replacement: the account is unreachable,
    #: not gone, and the fix is at the bridge rather than a relink here.
    may_need_auth: bool = False
    #: The connection whose feed this was judged against, and so the one the
    #: suggested replacement is an account of. Filled where the finding is
    #: served on its own (sync health); a run's own result is already about
    #: one connection.
    connection_id: uuid.UUID | None = None
    #: The run this finding came from, where the health check serves it, so
    #: the sync log can open that run. None inside a run's own record.
    run_id: uuid.UUID | None = None


class BankErrorInfo(ApiModel):
    """One entry from the bridge's `errlist`. `con.auth` means an institution
    needs re-authenticating, and the bridge's guide is explicit that these
    must be shown to the user."""

    code: str
    message: str
    connection_id: str | None = None
    #: On a `con.auth`: the accounts behind the lapsed connection
    #: (`services.simplefin_service._bank_error_records`). Empty on other
    #: codes, and on runs recorded before it was kept — their error still
    #: badges the nav, and the next sync names the accounts.
    account_ids: list[str] = []
    #: The run this finding came from, where the health check serves it, so
    #: the sync log can open that run. None inside a run's own record.
    run_id: uuid.UUID | None = None

    @computed_field
    @property
    def needs_auth(self) -> bool:
        """A sign-in lapse, which asks for attention; every other code (the
        90-day range cap) is a note. Served so the client keeps no copy of
        the rule (`domain.sync_attention.is_auth_error`)."""
        return is_auth_error(self.code)


class BalanceDriftInfo(ApiModel):
    """A reconciled account whose ledger disagrees with the bank after a sync.

    The bank's figure was always stored; what was missing was anyone saying
    so at the moment it changed. A gap here is the sync's own admission that
    something did not arrive.
    """

    account_id: uuid.UUID
    account_name: str
    bank_balance: Decimal
    ledger_cleared_balance: Decimal
    #: The gap with the rows the bank simply has not posted yet taken out —
    #: what someone would actually have to go and find. Defaulted for run
    #: records written before the split existed.
    unexplained_amount: Decimal | None = None
    unposted_cleared: Decimal | None = None
    #: Cleared rows a pending review holds beside the bank's own copy.
    in_review: Decimal | None = None

    #: The run this finding came from, where the health check serves it, so
    #: the sync log can open that run. None inside a run's own record.
    run_id: uuid.UUID | None = None


class NoLongerReportedInfo(ApiModel):
    """A linked row a run found missing from the feed, and what it did —
    `domain.bank_absence.Absence`. `action` is `removed` (a pending hold the
    sync wrote), `kept` (a row the person entered, or one the bank posted),
    or `reported_again` (a kept posted row whose id came back)."""

    transaction_id: uuid.UUID
    account_id: uuid.UUID
    date: date
    payee: str | None = None
    amount: Decimal
    sync_id: str | None = None
    kind: str
    action: str


class SyncResult(ApiModel):
    imported: int
    skipped: int
    #: Why each skipped row was skipped. A single count conflating "belonged
    #: to no linked account" with "already filed" is what made a nine-day
    #: outage read as a normal sync.
    skip_reasons: dict[str, int] = {}
    matched: int = 0
    #: Rows whose bank id was replaced wholesale and re-stamped onto the
    #: existing row, rather than imported beside it as a duplicate.
    adopted: int = 0
    review_queued: int = 0
    cleared: int = 0
    removed_pending: int = 0
    #: Rows the bank no longer reports that this run kept — a person's row
    #: linked to a hold that vanished, or a posted row whose id is gone.
    kept_unreported: int = 0
    orphaned_links: list[OrphanedLinkInfo] = []
    bank_errors: list[BankErrorInfo] = []
    balance_drift: list[BalanceDriftInfo] = []
    #: Opening balances this run declined to write because the gap did not
    #: have the shape of pre-window history — a sign flip, or a gap larger
    #: than the balance the bank reports. Each entry is one sentence naming
    #: both figures and what to do. See `domain.bank_balance.anchor_verdict`.
    refused_anchors: list[str] = []
    #: First syncs that wrote no opening balance because the account already
    #: had history from before the fetch window — one sentence each, naming
    #: the account and what to do. Informational, never a fault.
    anchors_skipped_for_history: list[str] = []
    #: Accounts whose first sync wrote a Starting Balance row to anchor the
    #: ledger to the bank's reported balance — the 90-day window cannot
    #: carry an older carried balance any other way.
    anchored: int = 0
    error: str | None = None
    global_used: int | None = None
    global_remaining: int | None = None
    account_used: int | None = None
    account_remaining: int | None = None


class ConnectionSyncOutcome(ApiModel):
    """What one connection did during a sync-all."""

    connection_id: uuid.UUID
    imported: int = 0
    skipped: int = 0
    adopted: int = 0
    error: str | None = None
    #: Carried per connection, not just in the totals: a broken link on one
    #: bank is the whole story of that connection's run.
    orphaned_links: list[OrphanedLinkInfo] = []
    bank_errors: list[BankErrorInfo] = []
    balance_drift: list[BalanceDriftInfo] = []
    refused_anchors: list[str] = []
    anchors_skipped_for_history: list[str] = []


class SyncAllResult(ApiModel):
    """Every connection's sync, totalled.

    One failing connection does not stop the others, so the totals and the
    per-connection list are both needed: "imported 4" is not the whole story
    when a second bank was rate-limited.
    """

    imported: int
    skipped: int
    skip_reasons: dict[str, int] = {}
    matched: int = 0
    adopted: int = 0
    review_queued: int = 0
    cleared: int = 0
    removed_pending: int = 0
    kept_unreported: int = 0
    anchored: int = 0
    connections: list[ConnectionSyncOutcome] = []


class RateLimitStatus(ApiModel):
    global_used: int
    global_remaining: int
    #: The day's budget for each bucket (`simplefin.limits`). Served so the
    #: client draws "3 / 12" from the number the service enforces; required,
    #: so a path that forgets them raises rather than drawing a guess.
    global_limit: int
    account_used: int
    account_remaining: int
    account_limit: int
    can_sync_global: bool
    can_sync_account: bool
    resets_at: str


class AccountSyncStatusResponse(ApiModel):
    account_id: uuid.UUID
    simplefin_account_id: str | None
    simplefin_sync_enabled: bool
    first_sync_complete: bool
    last_simplefin_sync_at: datetime | None
    simplefin_balance: Decimal | None

    model_config = {"from_attributes": True}


class TransactionMatchResponse(ApiModel):
    id: uuid.UUID
    synced_transaction_id: uuid.UUID
    manual_transaction_id: uuid.UUID
    confidence_score: Decimal
    status: str
    created_at: datetime

    model_config = {"from_attributes": True}


class RejectAllMatchesResponse(ApiModel):
    """Every open pair on an account, kept separate in one change."""

    rejected: int
    #: The change-log batch, so the toast's Undo reopens exactly these.
    batch_id: uuid.UUID | None = None


class SyncRunAccountResponse(ApiModel):
    """What one run did to one account.

    `feed_txn_count == 0` on an account the run was told to sync is the
    signature of a bank link that no longer resolves, and `feed_newest_date`
    is what says an account has quietly stopped receiving anything.
    """

    account_id: uuid.UUID | None = None
    account_name: str | None = None
    simplefin_account_id: str | None = None
    feed_txn_count: int = 0
    feed_oldest_date: date | None = None
    feed_newest_date: date | None = None
    imported: int = 0
    adopted: int = 0
    reidentified: bool = False
    orphaned: bool = False
    bank_balance: Decimal | None = None
    ledger_cleared_balance: Decimal | None = None
    #: Whether those two agreed. None when either was unknown, which is not
    #: the same as disagreeing. Recorded for every account the run touched,
    #: unlike `balance_drift`, which is deliberately only about reconciled
    #: ones — a tracking account's balance had nowhere to be checked before.
    balance_agrees: bool | None = None

    model_config = {"from_attributes": True}


class SyncRunResponse(ApiModel):
    id: uuid.UUID
    connection_id: uuid.UUID | None = None
    trigger: str
    status: str
    window_start: datetime | None = None
    window_end: datetime | None = None
    duration_ms: int | None = None
    error: str | None = None
    bank_errors: list[BankErrorInfo] = []
    orphaned_links: list[OrphanedLinkInfo] = []
    balance_drift: list[BalanceDriftInfo] = []
    refused_anchors: list[str] = []
    anchors_skipped_for_history: list[str] = []
    feed_txn_count: int = 0
    imported: int = 0
    skipped: int = 0
    skip_reasons: dict[str, int] = {}
    matched: int = 0
    adopted: int = 0
    cleared: int = 0
    review_queued: int = 0
    removed_pending: int = 0
    anchored: int = 0
    #: Each row behind `removed_pending`, and each row the run kept although
    #: the bank no longer reports it.
    no_longer_reported: list[NoLongerReportedInfo] = []
    #: Present when the run's writes can be taken back as a unit.
    change_batch_id: uuid.UUID | None = None
    undone_at: datetime | None = None
    created_at: datetime
    #: What this run found that needs a person, by kind
    #: (`domain.sync_attention.ATTENTION_KINDS`). Required: the log's verdict
    #: reads it, and a path that forgot it would report a broken run as fine.
    attention: list[str]

    @field_validator("refused_anchors", mode="before")
    @classmethod
    def _refusal_sentences(cls, v: list[str | dict] | None) -> list[str]:
        """The record names the account; the log shows the sentence."""
        return [refusal_text(r) for r in v or []]

    model_config = {"from_attributes": True}


class SyncRunUndoResult(ApiModel):
    """What "Undo this run" managed. `skipped` are changes left in place
    because the row was edited since — the person's later word wins."""

    undone: int
    skipped: int


class UnservedAccount(ApiModel):
    """An account the latest run was told to sync and the feed offered
    nothing for — no rows and no balance. The link is broken or the
    institution is unreachable; either way the account has stopped."""

    account_id: uuid.UUID
    account_name: str | None = None
    #: The run this finding came from, where the health check serves it, so
    #: the sync log can open that run. None inside a run's own record.
    run_id: uuid.UUID | None = None


class RefusedAnchorInfo(ApiModel):
    """A refused opening balance, where the health check serves it: the
    sentence, the account it is about, and the run that refused it.

    A run recorded before refusals named their account holds the sentence
    alone, so its account is None — it stands for the connection instead."""

    account_id: uuid.UUID | None
    account_name: str | None
    connection_id: uuid.UUID | None
    text: str
    run_id: uuid.UUID


class FailedSyncInfo(ApiModel):
    """A connection whose latest run could not proceed at all. It stands
    until that connection's next run that was not throttled."""

    connection_id: uuid.UUID
    error: str | None = None
    run_id: uuid.UUID


class SyncRunDetailResponse(SyncRunResponse):
    accounts: list[SyncRunAccountResponse] = []


class SyncRunListResponse(ApiModel):
    runs: list[SyncRunResponse]
    total_count: int


class SyncHealthResponse(ApiModel):
    """Whether anything about bank sync needs attention right now.

    Each finding stands until a later run looks at the same thing again
    (`domain.sync_attention.current_findings`), rather than the most recent
    *problem*: the question is "is this broken now", and a stale finding
    would answer it wrongly in both directions.
    """

    failed: list[FailedSyncInfo] = []
    orphaned_links: list[OrphanedLinkInfo] = []
    needs_auth: list[BankErrorInfo] = []
    #: Re-checked against the ledger as it is now, not as the run left it,
    #: so deleting the duplicates clears the badge without another sync.
    balance_drift: list[BalanceDriftInfo] = []
    #: Opening balances this run declined to write because the gap did not
    #: have the shape of pre-window history — a sign flip, or a gap larger
    #: than the balance the bank reports. Each entry is one sentence naming
    #: both figures and what to do. See `domain.bank_balance.anchor_verdict`.
    refused_anchors: list[RefusedAnchorInfo] = []
    unserved: list[UnservedAccount] = []
    #: Which of the lists above are non-empty, by kind — what lights the nav's
    #: dot. Built by the same rule as each run's `attention`.
    attention: list[str] = []
    last_run_at: datetime | None = None
