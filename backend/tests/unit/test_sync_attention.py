"""What makes a sync run need a person's attention — the one rule the run
log's pill and the nav's dot both read."""

from dataclasses import dataclass, field
from decimal import Decimal

from igab.domain.sync_attention import current_findings, findings_of, is_auth_error


@dataclass
class RunAccount:
    account_id: str | None = "acct-1"
    account_name: str | None = "Cascade Point HYSA"
    feed_txn_count: int = 3
    bank_balance: Decimal | None = Decimal("100.00")
    orphaned: bool = False


@dataclass
class Run:
    seq: int = 1
    connection_id: str = "conn-1"
    status: str = "ok"
    error: str | None = None
    bank_errors: list[dict] = field(default_factory=list)
    orphaned_links: list[dict] = field(default_factory=list)
    balance_drift: list[dict] = field(default_factory=list)
    refused_anchors: list[str] | None = field(default_factory=list)
    accounts: list[RunAccount] = field(default_factory=lambda: [RunAccount()])


CAPPED = {
    "code": "gen.api",
    "message": "Requested date range exceeds limit of 90 days and was capped.",
}
LAPSED = {"code": "con.auth", "message": "Harborstone may need attention. Auth required"}


class TestAttention:
    def test_a_clean_run_needs_nothing(self):
        assert findings_of(Run()).attention == []

    def test_a_range_capped_notice_alone_is_not_attention(self):
        """The bridge's 90-day note is a note: nothing to do about it."""
        assert findings_of(Run(bank_errors=[CAPPED])).attention == []

    def test_a_lapsed_sign_in_is(self):
        findings = findings_of(Run(bank_errors=[CAPPED, LAPSED]))
        assert findings.attention == ["needs_auth"]
        assert findings.needs_auth == [LAPSED]

    def test_a_refused_opening_balance_is(self):
        """The run log already called this broken while the dot ignored it."""
        run = Run(refused_anchors=["Sapphire Visa: opening balance refused"])
        assert findings_of(run).attention == ["refused_anchors"]

    def test_an_account_the_feed_sent_nothing_for_is(self):
        run = Run(accounts=[RunAccount(feed_txn_count=0, bank_balance=None)])
        findings = findings_of(run)
        assert findings.attention == ["unserved"]
        assert [a.account_name for a in findings.unserved] == ["Cascade Point HYSA"]

    def test_an_account_with_a_balance_but_no_rows_is_served(self):
        run = Run(accounts=[RunAccount(feed_txn_count=0)])
        assert findings_of(run).attention == []

    def test_an_orphaned_account_is_unserved_and_orphaned(self):
        run = Run(orphaned_links=[{"account_id": "acct-1"}], accounts=[RunAccount(orphaned=True)])
        assert findings_of(run).attention == ["orphaned_links", "unserved"]

    def test_drift_is(self):
        assert findings_of(Run(balance_drift=[{"account_id": "acct-1"}])).attention == [
            "balance_drift"
        ]

    def test_a_run_recorded_before_refusals_were_kept(self):
        assert findings_of(Run(refused_anchors=None)).attention == []

    def test_a_failed_run_is(self):
        findings = findings_of(Run(status="error", error="Bridge did not answer", accounts=[]))
        assert findings.attention == ["failed"]
        assert findings.failed == [{"error": "Bridge did not answer"}]

    def test_a_throttled_run_is_not(self):
        assert findings_of(Run(status="rate_limited", error="Quota", accounts=[])).attention == []


def _covers(account_id: str, **row) -> RunAccount:
    return RunAccount(account_id=account_id, **row)


EMPTY = {"feed_txn_count": 0, "bank_balance": None}


def _syncing(runs) -> set[str]:
    """Every account the runs mention, as the accounts the sync still takes."""
    return {a.account_id for run in runs for a in run.accounts if a.account_id is not None}


def _standing(*runs: Run, syncing: set[str] | None = None) -> list[tuple[int, list[str]]]:
    """Each standing run's seq and kinds, so a case reads as one line."""
    found = current_findings(runs, _syncing(runs) if syncing is None else syncing)
    return [(run.seq, f.attention) for run, f in found]


class TestCurrentFindings:
    def test_a_one_account_run_leaves_another_accounts_finding_standing(self):
        """The regression: a full sync found checking empty, a later sync of
        savings alone cleared it, though nothing had looked at checking."""
        full = Run(seq=1, accounts=[_covers("checking", **EMPTY), _covers("savings")])
        one = Run(seq=2, accounts=[_covers("savings")])
        assert _standing(full, one) == [(1, ["unserved"])]

    def test_a_later_run_covering_the_account_clears_it(self):
        full = Run(seq=1, accounts=[_covers("checking", **EMPTY), _covers("savings")])
        again = Run(seq=2, accounts=[_covers("checking")])
        assert _standing(full, again) == []

    def test_a_later_run_that_still_finds_it_moves_the_finding_to_that_run(self):
        full = Run(seq=1, accounts=[_covers("checking", **EMPTY)])
        again = Run(seq=2, accounts=[_covers("checking", **EMPTY)])
        assert _standing(full, again) == [(2, ["unserved"])]

    def test_orphans_and_drift_follow_the_account_too(self):
        """Recorded findings hold the account id as a string, the run's rows
        as whatever the row holds: one key for both."""
        full = Run(
            seq=1,
            orphaned_links=[{"account_id": "checking"}],
            balance_drift=[{"account_id": "card"}],
            accounts=[_covers("checking", orphaned=True), _covers("card"), _covers("savings")],
        )
        card_again = Run(seq=2, accounts=[_covers("card")])
        savings = Run(seq=3, accounts=[_covers("savings")])
        assert _standing(full, card_again, savings) == [(1, ["orphaned_links", "unserved"])]

    def test_the_order_given_does_not_matter(self):
        full = Run(seq=1, accounts=[_covers("checking", **EMPTY)])
        again = Run(seq=2, accounts=[_covers("checking")])
        assert _standing(again, full) == []

    def test_a_failed_run_covers_nothing(self):
        """It recorded no accounts, so a finding from before it still stands."""
        full = Run(seq=1, accounts=[_covers("checking", **EMPTY)])
        failed = Run(seq=2, status="error", error="Bridge did not answer", accounts=[])
        assert _standing(full, failed) == [(1, ["unserved"]), (2, ["failed"])]

    def test_the_next_run_that_reaches_the_bank_clears_a_failure(self):
        failed = Run(seq=1, status="error", error="Bridge did not answer", accounts=[])
        ok = Run(seq=2)
        assert _standing(failed, ok) == []

    def test_a_throttled_run_does_not_clear_a_failure(self):
        failed = Run(seq=1, status="error", error="Bridge did not answer", accounts=[])
        throttled = Run(seq=2, status="rate_limited", error="Quota", accounts=[])
        assert _standing(failed, throttled) == [(1, ["failed"])]

    def test_only_the_latest_failure_stands(self):
        older = Run(seq=1, status="error", error="Bridge did not answer", accounts=[])
        newer = Run(seq=2, status="error", error="Bridge refused the token", accounts=[])
        [(run, found)] = current_findings([older, newer], set())
        assert found.failed == [{"error": "Bridge refused the token"}]

    def test_one_connections_failure_is_not_cleared_by_another(self):
        failed = Run(seq=1, status="error", error="Bridge did not answer", accounts=[])
        other = Run(seq=2, connection_id="conn-2", accounts=[_covers("card")])
        assert _standing(failed, other) == [(1, ["failed"])]

    def test_a_refusal_follows_its_account(self):
        refusal = {"account_id": "card", "account_name": "Sapphire Visa", "text": "refused"}
        full = Run(seq=1, refused_anchors=[refusal], accounts=[_covers("card"), _covers("savings")])
        savings = Run(seq=2, accounts=[_covers("savings")])
        assert _standing(full, savings) == [(1, ["refused_anchors"])]
        assert _standing(full, savings, Run(seq=3, accounts=[_covers("card")])) == []

    def test_an_account_the_sync_no_longer_takes_has_no_standing_finding(self):
        """The regression: checking's link broke, the person unlinked it, and
        no run would ever cover it again — so its finding stood until the log
        was purged, lighting the dot with nothing left to do about it."""
        refusal = {"account_id": "card", "account_name": "Sapphire Visa", "text": "refused"}
        full = Run(
            seq=1,
            status="degraded",
            orphaned_links=[{"account_id": "checking"}],
            balance_drift=[{"account_id": "card"}],
            refused_anchors=[refusal],
            accounts=[_covers("checking", orphaned=True), _covers("card"), _covers("savings")],
        )
        later = Run(seq=2, accounts=[_covers("savings")])
        assert _standing(full, later, syncing={"savings"}) == []

    def test_an_account_still_syncing_keeps_its_finding(self):
        full = Run(
            seq=1,
            orphaned_links=[{"account_id": "checking"}],
            accounts=[_covers("checking", orphaned=True), _covers("savings")],
        )
        later = Run(seq=2, accounts=[_covers("savings")])
        assert _standing(full, later, syncing={"checking"}) == [(1, ["orphaned_links", "unserved"])]

    def test_a_connections_findings_do_not_depend_on_its_accounts(self):
        """A lapse, a failure and a sentence-only refusal are the bank's: an
        empty target list leaves them standing."""
        lapsed = Run(seq=1, bank_errors=[LAPSED], refused_anchors=["Sapphire Visa: refused"])
        failed = Run(seq=2, connection_id="conn-2", status="error", error="Down", accounts=[])
        assert _standing(lapsed, failed, syncing=set()) == [
            (1, ["needs_auth", "refused_anchors"]),
            (2, ["failed"]),
        ]

    def test_a_lapse_stands_until_the_next_run_that_reached_the_bank(self):
        """The bridge reports every lapse on every request, so any reached run
        speaks for them; a failed or throttled one never asked."""
        lapsed = Run(seq=1, bank_errors=[LAPSED], refused_anchors=["Sapphire Visa: refused"])
        failed = Run(seq=2, status="error", error="Bridge did not answer", accounts=[])
        throttled = Run(seq=3, status="rate_limited", accounts=[])
        assert _standing(lapsed, failed, throttled) == [
            (1, ["needs_auth", "refused_anchors"]),
            (2, ["failed"]),
        ]
        assert _standing(lapsed, failed, throttled, Run(seq=4, accounts=[])) == []


class TestIsAuthError:
    def test_a_lapsed_sign_in_is(self):
        assert is_auth_error("con.auth")

    def test_the_range_cap_and_a_missing_code_are_not(self):
        assert not is_auth_error("gen.api")
        assert not is_auth_error(None)
