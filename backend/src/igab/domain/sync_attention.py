"""What makes a bank sync need a person's attention.

One rule, read twice: each run in the sync log carries the kinds it found
(`SyncRun.attention`), and the health check that lights the nav's dot asks
`current_findings` which of those findings still stand. They used to be two
rules on the client — the log's verdict counted a refused opening balance and
the dot did not, and neither counted an account the feed had sent nothing
for — so the dot and the log disagreed about the same run.

Pure: it reads a run's recorded fields and nothing else.
"""

from collections.abc import Collection, Hashable, Iterable, Sequence
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Any, Protocol

#: The bridge's code for an institution whose sign-in has lapsed. Every other
#: code is shown in the run's detail and never asks for attention — the
#: 90-day `gen.api` "range capped" note above all, which is the bridge telling
#: us it trimmed a request, not that anything is wrong.
AUTH_ERROR_CODE = "con.auth"

#: The kinds, in the order a run's `attention` lists them. Each is the name of
#: the health field that carries its findings.
ATTENTION_KINDS = (
    "failed",
    "needs_auth",
    "orphaned_links",
    "unserved",
    "balance_drift",
    "refused_anchors",
)

#: A run that asked the bank and heard back. Only these speak for what the
#: bank said about its sign-ins and its opening balances.
REACHED_STATUSES = ("ok", "degraded")
#: A run that could not proceed at all — the bridge refused, timed out, or
#: the run itself crashed. It found nothing, which is the finding.
FAILED_STATUS = "error"
#: A run the quota held back before it asked anything. It says nothing
#: about the bank, so it neither raises a finding nor clears one.
THROTTLED_STATUS = "rate_limited"


def is_auth_error(code: str | None) -> bool:
    """Whether a bridge error asks the person to sign in again."""
    return code == AUTH_ERROR_CODE


class RunAccountLike(Protocol):
    @property
    def account_id(self) -> Any: ...
    @property
    def feed_txn_count(self) -> int: ...
    @property
    def bank_balance(self) -> Decimal | None: ...
    @property
    def orphaned(self) -> bool: ...


class RunLike(Protocol):
    @property
    def seq(self) -> int: ...
    @property
    def connection_id(self) -> Hashable: ...
    @property
    def status(self) -> str: ...
    @property
    def error(self) -> str | None: ...
    @property
    def bank_errors(self) -> list[dict]: ...
    @property
    def orphaned_links(self) -> list[dict]: ...
    @property
    def balance_drift(self) -> list[dict]: ...
    @property
    def refused_anchors(self) -> Sequence[str | dict] | None: ...
    @property
    def accounts(self) -> Sequence[RunAccountLike]: ...


def refusal_record(account_id: Any, account_name: str, text: str) -> dict:
    """A refused opening balance as a run records it: the account it is
    about, and the sentence the log shows."""
    return {"account_id": str(account_id), "account_name": account_name, "text": text}


def refusal_text(entry: str | dict) -> str:
    """A recorded refusal's sentence. Runs recorded before refusals named
    their account hold the sentence alone."""
    return entry if isinstance(entry, str) else entry["text"]


def is_unserved(account: RunAccountLike) -> bool:
    """An account the run was told to sync and the feed offered nothing for —
    no rows and no balance — or whose link no longer resolves. Whatever the
    cause, it has stopped importing."""
    return account.orphaned or (account.feed_txn_count == 0 and account.bank_balance is None)


@dataclass(frozen=True)
class Findings:
    """What one run (or the health check, across runs) found wrong."""

    failed: list[dict]
    needs_auth: list[dict]
    orphaned_links: list[dict]
    unserved: list[Any]
    balance_drift: list[dict]
    #: A run's `refusal_record`s, or a bare sentence from a run recorded
    #: before refusals named their account; the health check's served records.
    refused_anchors: Sequence[Any]

    @property
    def attention(self) -> list[str]:
        """The kinds present, in `ATTENTION_KINDS` order. Empty is healthy."""
        return [kind for kind in ATTENTION_KINDS if getattr(self, kind)]


def findings_of(run: RunLike) -> Findings:
    """A run's findings, read from its record."""
    return Findings(
        failed=[{"error": run.error}] if run.status == FAILED_STATUS else [],
        needs_auth=[e for e in run.bank_errors if is_auth_error(e.get("code"))],
        orphaned_links=list(run.orphaned_links),
        unserved=[a for a in run.accounts if a.account_id is not None and is_unserved(a)],
        balance_drift=list(run.balance_drift),
        refused_anchors=list(run.refused_anchors or []),
    )


def _account_key(account_id: Any) -> str:
    """Run rows hold a UUID and the recorded findings hold its string."""
    return str(account_id)


def current_findings[R: RunLike](
    runs: Iterable[R], syncing: Collection[Any]
) -> list[tuple[R, Findings]]:
    """The findings that still stand, each with the run that found it,
    oldest run first. The one answer to "what is wrong right now".

    `syncing` is the accounts the sync still takes as targets
    (`AccountRepository.get_syncing`, the query the sync chooses them by). A
    finding about any other account no longer stands: once an account is
    unlinked, closed, deleted or has its sync turned off, no run will ever
    cover it again, so its broken link lit the dot until the log was purged,
    with nothing the person could do about it.

    A finding stands until a later run looks at the same thing again:

    - About an account (a broken link, an empty feed, drift, a refused
      opening balance): until a later
      run covers that account — has a row for it, as `_record_run` writes
      one per account it was told to sync. Reading each connection's latest
      run instead let a one-account sync of the savings account clear the
      checking account's broken link, which nothing had looked at again.
    - About a connection's bank (a lapsed sign-in, and a refusal recorded
      before refusals named their account): until its next run that reached
      the bank. The bridge reports every lapse on every request, whichever
      accounts were asked for.
    - A failed run: until the connection's next run that was not throttled.

    Correct over any set of runs that holds each account's newest covering
    run and each connection's newest reached and newest unthrottled runs
    (`SyncRunRepository.runs_for_health` fetches exactly those).
    """
    targets = {_account_key(a) for a in syncing}
    seen_accounts: set[str] = set()
    reached: set[Hashable] = set()
    settled: set[Hashable] = set()
    standing: list[tuple[R, Findings]] = []
    for run in sorted(runs, key=lambda r: r.seq, reverse=True):
        found = findings_of(run)
        covered = {_account_key(a.account_id) for a in run.accounts if a.account_id is not None}
        fresh = (covered - seen_accounts) & targets
        seen_accounts |= covered
        speaks_for_bank = run.status in REACHED_STATUSES and run.connection_id not in reached
        if run.status in REACHED_STATUSES:
            reached.add(run.connection_id)
        latest_settled = run.status != THROTTLED_STATUS and run.connection_id not in settled
        if run.status != THROTTLED_STATUS:
            settled.add(run.connection_id)
        now = replace(
            found,
            failed=found.failed if latest_settled else [],
            needs_auth=found.needs_auth if speaks_for_bank else [],
            refused_anchors=[
                r
                for r in found.refused_anchors
                if (
                    _account_key(r["account_id"]) in fresh
                    if isinstance(r, dict)
                    else speaks_for_bank
                )
            ],
            orphaned_links=[
                o for o in found.orphaned_links if _account_key(o.get("account_id")) in fresh
            ],
            unserved=[a for a in found.unserved if _account_key(a.account_id) in fresh],
            balance_drift=[
                d for d in found.balance_drift if _account_key(d.get("account_id")) in fresh
            ],
        )
        if now.attention:
            standing.append((run, now))
    return standing[::-1]
