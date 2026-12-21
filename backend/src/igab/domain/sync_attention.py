"""What makes a bank sync need a person's attention.

One rule, read twice: each run in the sync log carries the kinds it found
(`SyncRun.attention`), and the health check that lights the nav's dot builds
its own from each connection's latest run. They used to be two rules on the
client — the log's verdict counted a refused opening balance and the dot did
not, and neither counted an account the feed had sent nothing for — so the
dot and the log disagreed about the same run.

Pure: it reads a run's recorded fields and nothing else.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Protocol

#: The bridge's code for an institution whose sign-in has lapsed. Every other
#: code is shown in the run's detail and never asks for attention — the
#: 90-day `gen.api` "range capped" note above all, which is the bridge telling
#: us it trimmed a request, not that anything is wrong.
AUTH_ERROR_CODE = "con.auth"

#: The kinds, in the order a run's `attention` lists them. Each is the name of
#: the health field that carries its findings.
ATTENTION_KINDS = ("needs_auth", "orphaned_links", "unserved", "balance_drift", "refused_anchors")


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
    def bank_errors(self) -> list[dict]: ...
    @property
    def orphaned_links(self) -> list[dict]: ...
    @property
    def balance_drift(self) -> list[dict]: ...
    @property
    def refused_anchors(self) -> Sequence[str] | None: ...
    @property
    def accounts(self) -> Sequence[RunAccountLike]: ...


def is_unserved(account: RunAccountLike) -> bool:
    """An account the run was told to sync and the feed offered nothing for —
    no rows and no balance — or whose link no longer resolves. Whatever the
    cause, it has stopped importing."""
    return account.orphaned or (account.feed_txn_count == 0 and account.bank_balance is None)


@dataclass(frozen=True)
class Findings:
    """What one run (or the health check, across runs) found wrong."""

    needs_auth: list[dict]
    orphaned_links: list[dict]
    unserved: list[Any]
    balance_drift: list[dict]
    refused_anchors: list[str]

    @property
    def attention(self) -> list[str]:
        """The kinds present, in `ATTENTION_KINDS` order. Empty is healthy."""
        return [kind for kind in ATTENTION_KINDS if getattr(self, kind)]


def findings_of(run: RunLike) -> Findings:
    """A run's findings, read from its record."""
    return Findings(
        needs_auth=[e for e in run.bank_errors if is_auth_error(e.get("code"))],
        orphaned_links=list(run.orphaned_links),
        unserved=[a for a in run.accounts if a.account_id is not None and is_unserved(a)],
        balance_drift=list(run.balance_drift),
        refused_anchors=list(run.refused_anchors or []),
    )
