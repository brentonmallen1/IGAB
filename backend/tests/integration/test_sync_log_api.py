"""The sync log's endpoints, and the health check that badges the nav.

The route order matters here: `/sync-runs/health` is declared before
`/sync-runs/{run_id}`, because FastAPI matches in declaration order and would
otherwise try to parse "health" as a UUID.
"""

import pytest
from sqlalchemy import select

from igab.db.models import Budget, SimpleFINConnection, SyncRun, SyncRunAccount, User

from .factories import create_budget, create_simplefin_connection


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
        await _add_run(db_session, budget, status="degraded", orphaned_links=[ORPHAN])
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
        await _add_run(db_session, budget, status="degraded", orphaned_links=[ORPHAN])
        await _add_run(db_session, budget, status="ok")
        await db_session.commit()

        resp = await api_client.get(f"/api/v1/{budget.id}/simplefin/sync-runs/health")
        assert resp.json()["orphaned_links"] == []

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
        await _add_run(
            db_session,
            budget,
            connection_id=harborstone.id,
            status="degraded",
            orphaned_links=[ORPHAN],
        )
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
        await _add_run(
            db_session,
            budget,
            connection_id=harborstone.id,
            status="degraded",
            orphaned_links=[ORPHAN],
        )
        await _add_run(db_session, budget, connection_id=card_issuer.id, bank_errors=[auth])
        last = await _add_run(db_session, budget, connection_id=harborstone.id, status="ok")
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
