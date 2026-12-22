"""The sync log's endpoints, and the health check that badges the nav.

The route order matters here: `/sync-runs/health` is declared before
`/sync-runs/{run_id}`, because FastAPI matches in declaration order and would
otherwise try to parse "health" as a UUID.
"""

from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.db.models import Budget, SimpleFINConnection, SyncRun, SyncRunAccount, User

from .factories import create_account, create_budget, create_simplefin_connection


async def _budget(api_client, db_session) -> Budget:
    """A budget the overridden test user owns, so BudgetAccess admits it."""
    budget = await create_budget(db_session, api_client.test_user)
    await db_session.flush()
    return budget


async def _connection(db_session, budget) -> SimpleFINConnection:
    """The budget's bank connection, made the first time a test needs it."""
    found = (
        (
            await db_session.execute(
                select(SimpleFINConnection)
                .where(SimpleFINConnection.budget_id == budget.id)
                .order_by(SimpleFINConnection.created_at, SimpleFINConnection.id)
            )
        )
        .scalars()
        .first()
    )
    if found is not None:
        return found
    owner = await db_session.get(User, budget.user_id)
    return await create_simplefin_connection(db_session, owner, budget)


async def _add_run(db_session, budget, **over) -> SyncRun:
    """A run by the budget's connection, unless the test names another."""
    if "connection_id" not in over:
        over["connection_id"] = (await _connection(db_session, budget)).id
    fields = {
        "budget_id": budget.id,
        "trigger": "global",
        "status": "ok",
        "feed_txn_count": 4,
        "imported": 2,
        "skipped": 2,
        "skip_reasons": {"already_posted": 2},
        "bank_errors": [],
        "orphaned_links": [],
    }
    fields.update(over)
    run = SyncRun(**fields)
    db_session.add(run)
    await db_session.flush()
    return run


ORPHAN = {
    "account_id": "00000000-0000-0000-0000-000000000001",
    "account_name": "Harborstone Checking",
    "stored_simplefin_id": "ACT-retired",
    "suggested_feed_id": "ACT-current",
    "suggested_feed_name": "HARBORSTONE EVERYDAY CHECKING",
}


def _orphan(account) -> dict:
    """`ORPHAN`, about a real account, so a run can say it covered it."""
    return {**ORPHAN, "account_id": str(account.id), "account_name": account.name}


REFUSAL_TEXT = "Sapphire Visa: no opening balance was written — the gap had the wrong sign"


def _refusal(account) -> dict:
    """A refused opening balance as a run records it: the account and the
    sentence the log shows."""
    return {"account_id": str(account.id), "account_name": account.name, "text": REFUSAL_TEXT}


async def _covers(db_session, run, *accounts, **row) -> None:
    """Record that `run` synced each account. A run covers exactly the
    accounts it has rows for, the way `_record_run` writes one per target."""
    fields = {"feed_txn_count": 3, "bank_balance": Decimal("100.00"), "orphaned": False} | row
    for account in accounts:
        db_session.add(
            SyncRunAccount(
                sync_run_id=run.id, account_id=account.id, account_name=account.name, **fields
            )
        )
    await db_session.flush()


async def _linked(db_session, budget, name: str, connection=None):
    """An account a connection syncs (the budget's, unless named): linked,
    open, sync on — what a run covers and what its findings are about."""
    account = await create_account(db_session, budget, name, simplefin_account_id=f"ACT-{name}")
    account.simplefin_connection_id = (connection or await _connection(db_session, budget)).id
    await db_session.flush()
    return account


#: Every way an account stops being one the sync takes as a target, each
#: through the endpoint a person would use.
LEAVES_THE_SYNC = {
    "unlinked": ("DELETE", "/api/v1/accounts/{id}/link-simplefin", None),
    "closed": ("PATCH", "/api/v1/accounts/{id}", {"is_closed": True}),
    "deleted": ("DELETE", "/api/v1/accounts/{id}", None),
    "sync turned off": (
        "PATCH",
        "/api/v1/accounts/{id}/simplefin-settings?simplefin_sync_enabled=false",
        None,
    ),
}


class TestSyncRunList:
    @pytest.mark.asyncio
    async def test_runs_come_back_newest_first(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        await _add_run(db_session, budget, imported=1)
        await _add_run(db_session, budget, imported=9)
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs")
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["total_count"] == 2
        # Both rows share a transaction timestamp, so this only holds because
        # ordering is by the identity `seq`.
        assert body["runs"][0]["imported"] == 9

    @pytest.mark.asyncio
    async def test_a_run_carries_its_skip_reasons(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        await _add_run(db_session, budget, skip_reasons={"foreign_account": 586})
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs")
        assert resp.json()["runs"][0]["skip_reasons"] == {"foreign_account": 586}


class TestSyncRunDetail:
    @pytest.mark.asyncio
    async def test_detail_carries_per_account_rows(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        run = await _add_run(db_session, budget)
        db_session.add(
            SyncRunAccount(
                sync_run_id=run.id,
                account_name="Harborstone Checking",
                simplefin_account_id="ACT-retired",
                feed_txn_count=0,
                orphaned=True,
            )
        )
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/{run.id}")
        assert resp.status_code == 200, resp.text
        [account] = resp.json()["accounts"]
        assert account["account_name"] == "Harborstone Checking"
        assert account["feed_txn_count"] == 0
        assert account["orphaned"] is True

    @pytest.mark.asyncio
    async def test_a_run_from_another_budget_is_not_found(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        run = await _add_run(db_session, budget, budget_id=None)
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/{run.id}")
        assert resp.status_code == 404


class TestSyncHealth:
    @pytest.mark.asyncio
    async def test_health_is_clean_with_no_runs(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")
        assert resp.status_code == 200, resp.text
        assert resp.json()["orphaned_links"] == []
        assert resp.json()["last_run_at"] is None

    @pytest.mark.asyncio
    async def test_health_reports_an_orphaned_link(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        run = await _add_run(
            db_session, budget, status="degraded", orphaned_links=[_orphan(checking)]
        )
        await _covers(db_session, run, checking, orphaned=True)
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")
        body = resp.json()
        assert body["orphaned_links"][0]["account_name"] == "Harborstone Checking"
        assert body["orphaned_links"][0]["suggested_feed_id"] == "ACT-current"

    @pytest.mark.asyncio
    async def test_a_fixed_link_clears_the_badge(self, api_client, db_session):
        """Health reads the latest run, not the latest problem. A finding that
        outlives its fix is how a badge becomes noise people scroll past."""
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        broken = await _add_run(
            db_session, budget, status="degraded", orphaned_links=[_orphan(checking)]
        )
        await _covers(db_session, broken, checking, orphaned=True)
        fixed = await _add_run(db_session, budget, status="ok")
        await _covers(db_session, fixed, checking)
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")
        assert resp.json()["orphaned_links"] == []
        assert resp.json()["attention"] == []

    @pytest.mark.asyncio
    async def test_a_one_account_run_on_another_account_keeps_this_accounts_finding(
        self, api_client, db_session
    ):
        """Health read each connection's latest run, so syncing one account
        answered for all of them: a full sync found Harborstone Checking's link
        broken and its feed empty, the person then synced Cascade Point HYSA
        alone, and both findings vanished though nothing about the checking
        account had been looked at again."""
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        full = await _add_run(
            db_session, budget, status="degraded", orphaned_links=[_orphan(checking)]
        )
        await _covers(
            db_session, full, checking, orphaned=True, feed_txn_count=0, bank_balance=None
        )
        await _covers(db_session, full, savings)
        one = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, one, savings)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert [o["account_id"] for o in body["orphaned_links"]] == [str(checking.id)]
        assert [o["run_id"] for o in body["orphaned_links"]] == [str(full.id)]
        assert [u["account_id"] for u in body["unserved"]] == [str(checking.id)]
        assert body["attention"] == ["orphaned_links", "unserved"]
        await db_session.refresh(one)
        assert body["last_run_at"] == one.created_at.isoformat().replace("+00:00", "Z")

    @pytest.mark.asyncio
    async def test_a_later_run_that_covers_the_account_and_finds_it_clean_clears_it(
        self, api_client, db_session
    ):
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        full = await _add_run(
            db_session, budget, status="degraded", orphaned_links=[_orphan(checking)]
        )
        await _covers(
            db_session, full, checking, orphaned=True, feed_txn_count=0, bank_balance=None
        )
        await _covers(db_session, full, savings)
        relinked = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, relinked, checking)
        other = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, other, savings)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["orphaned_links"] == []
        assert body["unserved"] == []
        assert body["attention"] == []

    @pytest.mark.asyncio
    async def test_a_one_account_run_on_another_account_keeps_this_accounts_refusal(
        self, api_client, db_session
    ):
        """A refused opening balance is about one account. Read as the bank's,
        a one-account sync of savings cleared the card's refusal, though the
        card's anchor was still unwritten."""
        budget = await _budget(api_client, db_session)
        card = await _linked(db_session, budget, "Sapphire Visa")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        full = await _add_run(
            db_session, budget, status="degraded", refused_anchors=[_refusal(card)]
        )
        await _covers(db_session, full, card, savings)
        one = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, one, savings)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        # Served with its account and its run, so the banner can name the
        # card and open the run; the log's own list stays sentences.
        assert body["refused_anchors"] == [
            {
                "account_id": str(card.id),
                "account_name": "Sapphire Visa",
                "connection_id": str(full.connection_id),
                "text": REFUSAL_TEXT,
                "run_id": str(full.id),
            }
        ]
        assert body["attention"] == ["refused_anchors"]
        runs = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs")).json()["runs"]
        assert runs[1]["refused_anchors"] == [REFUSAL_TEXT]

    @pytest.mark.asyncio
    async def test_a_later_run_covering_the_account_clears_its_refusal(
        self, api_client, db_session
    ):
        budget = await _budget(api_client, db_session)
        card = await _linked(db_session, budget, "Sapphire Visa")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        full = await _add_run(
            db_session, budget, status="degraded", refused_anchors=[_refusal(card)]
        )
        await _covers(db_session, full, card, savings)
        again = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, again, card)
        other = await _add_run(db_session, budget, trigger="account", status="ok")
        await _covers(db_session, other, savings)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["refused_anchors"] == []
        assert body["attention"] == []

    @pytest.mark.asyncio
    async def test_a_refusal_recorded_as_a_sentence_alone_still_reads(self, api_client, db_session):
        """Runs from before refusals named their account hold the sentence
        only. They are the bank's, until its next run that reached it."""
        budget = await _budget(api_client, db_session)
        run = await _add_run(db_session, budget, status="degraded", refused_anchors=[REFUSAL_TEXT])
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()
        # No account to name, so it is the connection's; it still opens its run.
        assert body["refused_anchors"] == [
            {
                "account_id": None,
                "account_name": None,
                "connection_id": str(run.connection_id),
                "text": REFUSAL_TEXT,
                "run_id": str(run.id),
            }
        ]

        await _add_run(db_session, budget, status="ok")
        await db_session.commit()
        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()
        assert body["refused_anchors"] == []

    @pytest.mark.asyncio
    @pytest.mark.parametrize("how", list(LEAVES_THE_SYNC))
    async def test_a_finding_on_an_account_that_left_the_sync_clears(
        self, api_client, db_session, how
    ):
        """No run will ever cover an account the sync no longer takes, so its
        finding stood until the log was purged: Harborstone Checking was
        unlinked after its link broke, and the nav dot, the banner and the
        System warning went on calling it broken for a month, with nothing
        the person could do and no cloud on the account to say which."""
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        card = await _linked(db_session, budget, "Sapphire Visa")
        full = await _add_run(
            db_session,
            budget,
            status="degraded",
            orphaned_links=[_orphan(checking)],
            refused_anchors=[_refusal(card)],
        )
        await _covers(
            db_session, full, checking, orphaned=True, feed_txn_count=0, bank_balance=None
        )
        await _covers(db_session, full, savings, card)
        await db_session.commit()

        for account in (checking, card):
            method, path, body = LEAVES_THE_SYNC[how]
            resp = await api_client.request(
                method, path.format(id=account.id), **({"json": body} if body else {})
            )
            assert resp.status_code < 300, resp.text
        later = await _add_run(db_session, budget, status="ok")
        await _covers(db_session, later, savings)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["orphaned_links"] == []
        assert body["unserved"] == []
        assert body["refused_anchors"] == []
        assert body["attention"] == []

    @pytest.mark.asyncio
    async def test_a_finding_on_an_account_still_syncing_stands(self, api_client, db_session):
        """The other side of the filter: an account the sync still takes keeps
        its finding until a run covers it, whatever happens to its neighbours."""
        budget = await _budget(api_client, db_session)
        checking = await _linked(db_session, budget, "Harborstone Checking")
        savings = await _linked(db_session, budget, "Cascade Point HYSA")
        full = await _add_run(
            db_session, budget, status="degraded", orphaned_links=[_orphan(checking)]
        )
        await _covers(
            db_session, full, checking, orphaned=True, feed_txn_count=0, bank_balance=None
        )
        await _covers(db_session, full, savings)
        resp = await api_client.request("DELETE", f"/api/v1/accounts/{savings.id}/link-simplefin")
        assert resp.status_code == 204, resp.text
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert [o["account_id"] for o in body["orphaned_links"]] == [str(checking.id)]
        assert [u["account_id"] for u in body["unserved"]] == [str(checking.id)]
        assert body["attention"] == ["orphaned_links", "unserved"]

    @pytest.mark.asyncio
    async def test_a_failed_run_needs_attention(self, api_client, db_session):
        """A run that could not reach the bank at all found nothing, so it
        reported nothing, and the dot stayed dark on the one run that most
        needed reading."""
        budget = await _budget(api_client, db_session)
        failed = await _add_run(
            db_session, budget, status="error", error="Bridge did not answer", feed_txn_count=0
        )
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["attention"] == ["failed"]
        assert body["failed"] == [
            {
                "connection_id": str(failed.connection_id),
                "error": "Bridge did not answer",
                "run_id": str(failed.id),
            }
        ]
        runs = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs")).json()["runs"]
        assert runs[0]["attention"] == ["failed"]

    @pytest.mark.asyncio
    async def test_the_next_successful_run_clears_a_failure(self, api_client, db_session):
        budget = await _budget(api_client, db_session)
        await _add_run(db_session, budget, status="error", error="Bridge did not answer")
        await _add_run(db_session, budget, status="rate_limited", error="Quota reached")
        await _add_run(db_session, budget, status="ok")
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["failed"] == []
        assert body["attention"] == []

    @pytest.mark.asyncio
    async def test_a_throttled_run_does_not_clear_a_failure(self, api_client, db_session):
        """A quota-throttled run never asked the bank anything, so it says
        nothing about whether the failure before it has gone."""
        budget = await _budget(api_client, db_session)
        failed = await _add_run(db_session, budget, status="error", error="Bridge did not answer")
        await _add_run(db_session, budget, status="rate_limited", error="Quota reached")
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert [f["run_id"] for f in body["failed"]] == [str(failed.id)]

    @pytest.mark.asyncio
    async def test_another_banks_clean_run_does_not_clear_this_banks_finding(
        self, api_client, db_session
    ):
        """Two banks connected. Health read the budget's single latest run, so
        whichever bank synced second answered for both: Harborstone's broken
        link went unbadged the moment the card issuer's run came back clean."""
        budget = await _budget(api_client, db_session)
        harborstone = await create_simplefin_connection(db_session, api_client.test_user, budget)
        card_issuer = await create_simplefin_connection(db_session, api_client.test_user, budget)
        checking = await _linked(db_session, budget, "Harborstone Checking", harborstone)
        broken = await _add_run(
            db_session,
            budget,
            connection_id=harborstone.id,
            status="degraded",
            orphaned_links=[_orphan(checking)],
        )
        await _covers(db_session, broken, checking, orphaned=True)
        await _add_run(db_session, budget, connection_id=card_issuer.id, status="ok")
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        [orphan] = body["orphaned_links"]
        assert orphan["account_name"] == "Harborstone Checking"
        # The suggested replacement is an account on Harborstone's feed, so
        # that is the connection a relink goes through.
        assert orphan["connection_id"] == str(harborstone.id)

    @pytest.mark.asyncio
    async def test_a_banks_own_clean_run_clears_its_finding_and_leaves_the_others(
        self, api_client, db_session
    ):
        budget = await _budget(api_client, db_session)
        harborstone = await create_simplefin_connection(db_session, api_client.test_user, budget)
        card_issuer = await create_simplefin_connection(db_session, api_client.test_user, budget)
        auth = {"code": "con.auth", "message": "Auth required", "connection_id": "MBR-1"}
        checking = await _linked(db_session, budget, "Harborstone Checking", harborstone)
        broken = await _add_run(
            db_session,
            budget,
            connection_id=harborstone.id,
            status="degraded",
            orphaned_links=[_orphan(checking)],
        )
        await _covers(db_session, broken, checking, orphaned=True)
        await _add_run(db_session, budget, connection_id=card_issuer.id, bank_errors=[auth])
        last = await _add_run(db_session, budget, connection_id=harborstone.id, status="ok")
        await _covers(db_session, last, checking)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["orphaned_links"] == []
        assert [e["code"] for e in body["needs_auth"]] == ["con.auth"]
        await db_session.refresh(last)
        assert body["last_run_at"] == last.created_at.isoformat().replace("+00:00", "Z")

    @pytest.mark.asyncio
    async def test_a_run_by_a_connection_that_serves_another_budget_is_not_this_budgets_health(
        self, api_client, db_session
    ):
        """A connection used to be run against every budget its owner was in,
        and each of those runs called this budget's accounts broken links.
        That connection serves another budget now and will never run here
        again, so nothing would ever follow its last finding to clear it."""
        budget = await _budget(api_client, db_session)
        elsewhere = await create_budget(db_session, api_client.test_user, "Elsewhere")
        theirs = await create_simplefin_connection(db_session, api_client.test_user, elsewhere)
        await _add_run(
            db_session, budget, connection_id=theirs.id, status="degraded", orphaned_links=[ORPHAN]
        )
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()

        assert body["orphaned_links"] == []
        assert body["last_run_at"] is None

    @pytest.mark.asyncio
    async def test_health_surfaces_only_auth_errors(self, api_client, db_session):
        """`gen.api` (the capped-range notice) is ours to fix, not the user's."""
        budget = await _budget(api_client, db_session)
        await _add_run(
            db_session,
            budget,
            bank_errors=[
                {"code": "gen.api", "message": "range capped", "connection_id": None},
                {"code": "con.auth", "message": "Auth required", "connection_id": "MBR-1"},
            ],
        )
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")).json()
        assert [e["code"] for e in body["needs_auth"]] == ["con.auth"]
