"""What makes a sync run need a person's attention — the one rule the run
log's pill and the nav's dot both read."""

from dataclasses import dataclass, field
from decimal import Decimal

from igab.domain.sync_attention import findings_of, is_auth_error


@dataclass
class RunAccount:
    account_id: str | None = "acct-1"
    account_name: str | None = "Cascade Point HYSA"
    feed_txn_count: int = 3
    bank_balance: Decimal | None = Decimal("100.00")
    orphaned: bool = False


@dataclass
class Run:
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


class TestIsAuthError:
    def test_a_lapsed_sign_in_is(self):
        assert is_auth_error("con.auth")

    def test_the_range_cap_and_a_missing_code_are_not(self):
        assert not is_auth_error("gen.api")
        assert not is_auth_error(None)
