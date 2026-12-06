"""What is waiting on an account — one set of rows, however it is counted.

The sidebar's per-account count and the account page's review banner each
spelled their own predicate. The banner scoped itself to
`parent_transaction_id IS NULL` by hand, which is right for approval (a split
is approved as a whole) and wrong for a category: an unfiled split LINE is
unfiled spending. The sidebar counted those lines; the banner did not. Both
now read AWAITING_CATEGORY / AWAITING_APPROVAL, and this file pins that they
agree — case by case, so the case that used to differ is named.
"""

from datetime import date, timedelta

from sqlalchemy import func, select

from igab.db.models import Transaction
from igab.repositories.txn_filters import NOT_DELETED, NOT_RECONCILED, PARENT_ROW

from .factories import (
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_transaction,
    create_user,
    make_services,
)

TODAY = date.today()


async def _setup(db_session):
    user = await create_user(db_session)
    budget = await create_budget(db_session, user)
    checking = await create_account(db_session, budget, "Harborstone Checking")
    group = await create_category_group(db_session, budget, "Everyday")
    groceries = await create_category(db_session, budget, group, "Groceries")
    return budget, checking, groceries


async def _both_counts(db_session, account):
    services = make_services(db_session)
    sidebar = await services.account_repo.get_attention(account.id)
    banner = await services.transaction_repo.count_pending_review_for_account(account.id)
    return sidebar, banner


async def test_an_unfiled_split_line_counts_in_both(db_session):
    """The divergence: the banner skipped split lines."""
    budget, checking, groceries = await _setup(db_session)
    parent = await create_transaction(db_session, budget, checking, "-90.00", TODAY, is_split=True)
    await create_transaction(
        db_session,
        budget,
        checking,
        "-60.00",
        TODAY,
        category=groceries,
        parent_transaction_id=parent.id,
    )
    await create_transaction(
        db_session, budget, checking, "-30.00", TODAY, parent_transaction_id=parent.id
    )
    await db_session.flush()

    sidebar, banner = await _both_counts(db_session, checking)
    assert sidebar.uncategorized == 1
    assert banner["uncategorized"] == 1, "the banner used to read 0 here"
    assert banner["total"] == 1


async def test_a_split_is_approved_as_a_whole(db_session):
    """An unapproved split is one thing to approve, not one per line."""
    budget, checking, groceries = await _setup(db_session)
    parent = await create_transaction(
        db_session, budget, checking, "-90.00", TODAY, is_split=True, approved=False
    )
    for amount in ("-60.00", "-30.00"):
        await create_transaction(
            db_session,
            budget,
            checking,
            amount,
            TODAY,
            category=groceries,
            approved=False,
            parent_transaction_id=parent.id,
        )
    await db_session.flush()

    sidebar, banner = await _both_counts(db_session, checking)
    assert sidebar.unapproved == 1
    assert banner["unapproved"] == 1


async def test_both_halves_of_one_row_count_once_in_the_total(db_session):
    budget, checking, _ = await _setup(db_session)
    await create_transaction(db_session, budget, checking, "-12.00", TODAY, approved=False)
    await db_session.flush()

    sidebar, banner = await _both_counts(db_session, checking)
    assert (sidebar.uncategorized, sidebar.unapproved) == (1, 1)
    assert banner["both"] == 1 and banner["total"] == 1


async def test_pending_rows_are_on_their_way_not_waiting(db_session):
    """A pending row is counted as pending only — its amount is provisional,
    so it is not yet work to file or approve."""
    budget, checking, _ = await _setup(db_session)
    await create_transaction(
        db_session, budget, checking, "-40.00", TODAY, cleared="pending", approved=False
    )
    await db_session.flush()

    sidebar, banner = await _both_counts(db_session, checking)
    assert (sidebar.uncategorized, sidebar.unapproved, sidebar.pending) == (0, 0, 1)
    assert banner["total"] == 0


async def test_deleted_rows_count_nowhere(db_session):
    budget, checking, _ = await _setup(db_session)
    await create_transaction(
        db_session, budget, checking, "-40.00", TODAY, approved=False, is_deleted=True
    )
    await create_transaction(
        db_session, budget, checking, "-40.00", TODAY, cleared="pending", is_deleted=True
    )
    await db_session.flush()

    sidebar, banner = await _both_counts(db_session, checking)
    assert (sidebar.uncategorized, sidebar.unapproved, sidebar.pending) == (0, 0, 0)
    assert banner["total"] == 0


async def test_a_clear_account_reads_zero_without_a_row(db_session):
    """No rows at all: the grouped query returns nothing for the account, and
    the default is zeros rather than a missing key."""
    _, checking, _ = await _setup(db_session)
    services = make_services(db_session)
    counts = await services.account_repo.attention_counts_for([checking.id], TODAY)
    assert counts[checking.id].uncategorized == 0
    assert counts[checking.id].pending == 0


async def test_the_list_endpoint_serves_all_three(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    checking = await create_account(db_session, budget, "Harborstone Checking")
    await create_transaction(db_session, budget, checking, "-12.00", TODAY, approved=False)
    await create_transaction(db_session, budget, checking, "-40.00", TODAY, cleared="pending")
    await db_session.commit()

    r = await api_client.get(f"/api/v1/{budget.id}/accounts")
    assert r.status_code == 200, r.text
    [row] = r.json()
    assert (row["uncategorized_count"], row["unapproved_count"], row["pending_count"]) == (1, 1, 1)


class TestPendingIsOnItsWay:
    """A hold is not waiting on anyone. It is asked for approval once it posts,
    and "Enter now" takes it out of pending and approves it in one request."""

    async def test_a_hold_awaits_nothing_and_a_posted_row_awaits_approval(self, db_session):
        budget, checking, groceries = await _setup(db_session)
        hold = await create_transaction(
            db_session, budget, checking, "-40.00", TODAY, cleared="pending", approved=False
        )
        posted = await create_transaction(
            db_session, budget, checking, "-12.00", TODAY, category=groceries, approved=False
        )
        await db_session.flush()
        repo = make_services(db_session).transaction_repo
        got_hold = await repo.get_or_raise(hold.id)
        got_posted = await repo.get_or_raise(posted.id)
        assert (got_hold.awaiting_approval, got_hold.awaiting_category) == (False, False)
        assert (got_posted.awaiting_approval, got_posted.awaiting_category) == (True, False)

    async def test_the_unapproved_filter_leaves_holds_out(self, db_session):
        """It listed holds the badge never counted, so the two disagreed."""
        budget, checking, _ = await _setup(db_session)
        await create_transaction(
            db_session, budget, checking, "-40.00", TODAY, cleared="pending", approved=False
        )
        posted = await create_transaction(
            db_session, budget, checking, "-12.00", TODAY, approved=False
        )
        await db_session.flush()
        rows = await make_services(db_session).transaction_repo.get_for_account(
            checking.id, unapproved=True
        )
        assert [r.id for r in rows] == [posted.id]

    async def test_a_split_with_an_unfiled_line_waits_once_at_its_parent(self, db_session):
        """The register loads whole transactions; a count of lines could never
        be met by them."""
        budget, checking, groceries = await _setup(db_session)
        parent = await create_transaction(
            db_session, budget, checking, "-90.00", TODAY, is_split=True
        )
        line = await create_transaction(
            db_session, budget, checking, "-30.00", TODAY, parent_transaction_id=parent.id
        )
        await create_transaction(
            db_session,
            budget,
            checking,
            "-60.00",
            TODAY,
            category=groceries,
            parent_transaction_id=parent.id,
        )
        await db_session.flush()
        repo = make_services(db_session).transaction_repo
        assert (await repo.get_or_raise(parent.id)).awaiting_category is True
        assert (await repo.get_or_raise(line.id)).awaiting_category is False


async def test_enter_now_enters_and_approves_in_one_request(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    checking = await create_account(db_session, budget, "Harborstone Checking")
    hold = await create_transaction(
        db_session, budget, checking, "-40.00", TODAY, cleared="pending", approved=False
    )
    await db_session.commit()
    r = await api_client.patch(
        f"/api/v1/transactions/{hold.id}",
        params={"budget_id": str(budget.id)},
        json={"cleared": "uncleared", "approved": True},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["cleared"], body["approved"], body["awaiting_approval"]) == (
        "uncleared",
        True,
        False,
    )


class TestWhatReconcileHasLeft:
    """`unreconciled_count` — what the header reads to decide whether the
    Reconcile button has any work. Reported from a budget where every row on
    an account was reconciled and the button still invited another pass."""

    async def _count(self, db_session, account):
        services = make_services(db_session)
        return (await services.account_repo.get_attention(account.id)).unreconciled

    async def test_cleared_and_uncleared_rows_count_and_reconciled_ones_do_not(self, db_session):
        budget, checking, groceries = await _setup(db_session)
        for status in ("cleared", "uncleared", "reconciled", "reconciled"):
            await create_transaction(
                db_session, budget, checking, "-25.00", TODAY, category=groceries, cleared=status
            )
        await db_session.flush()
        assert await self._count(db_session, checking) == 2

    async def test_a_fully_reconciled_account_reads_zero(self, db_session):
        budget, checking, groceries = await _setup(db_session)
        for _ in range(3):
            await create_transaction(
                db_session,
                budget,
                checking,
                "-25.00",
                TODAY,
                category=groceries,
                cleared="reconciled",
            )
        await db_session.flush()
        assert await self._count(db_session, checking) == 0

    async def test_split_lines_and_deleted_rows_do_not_count(self, db_session):
        """A split is reconciled as its parent; a deleted row is not there."""
        budget, checking, groceries = await _setup(db_session)
        parent = await create_transaction(
            db_session, budget, checking, "-90.00", TODAY, is_split=True
        )
        for part in ("-60.00", "-30.00"):
            await create_transaction(
                db_session,
                budget,
                checking,
                part,
                TODAY,
                category=groceries,
                parent_transaction_id=parent.id,
            )
        await create_transaction(db_session, budget, checking, "-40.00", TODAY, is_deleted=True)
        await db_session.flush()
        assert await self._count(db_session, checking) == 1

    async def test_pending_and_future_rows_are_the_gap_from_the_register_filter(self, db_session):
        """The deliberate divergence, bounded: `is: unreconciled` lists a hold
        and a row dated tomorrow, and a reconcile can touch neither. The two
        numbers differ by exactly those rows and by nothing else."""
        budget, checking, groceries = await _setup(db_session)
        await create_transaction(db_session, budget, checking, "-25.00", TODAY, category=groceries)
        await create_transaction(db_session, budget, checking, "-40.00", TODAY, cleared="pending")
        await create_transaction(
            db_session, budget, checking, "-15.00", TODAY + timedelta(days=3), cleared="uncleared"
        )
        await db_session.flush()

        register = (
            await db_session.execute(
                select(func.count(Transaction.id)).where(
                    Transaction.account_id == checking.id, NOT_DELETED, PARENT_ROW, NOT_RECONCILED
                )
            )
        ).scalar_one()
        header = await self._count(db_session, checking)
        assert (register, header) == (3, 1)
        assert register - header == 2  # the hold and the future-dated row

    async def test_the_count_is_the_reconcile_screens_own_partition(self, db_session):
        """The header and the reconcile screen count one set: what the screen
        calls uncleared, plus the cleared rows it is about to sign off."""
        budget, checking, groceries = await _setup(db_session)
        for status in ("cleared", "cleared", "uncleared", "reconciled", "pending"):
            await create_transaction(
                db_session, budget, checking, "-25.00", TODAY, category=groceries, cleared=status
            )
        await db_session.flush()
        services = make_services(db_session)
        status = await services.reconciliation.get_status(checking.id)
        cleared_awaiting = 2
        assert (
            await self._count(db_session, checking) == status["uncleared_count"] + cleared_awaiting
        )
        assert (status["uncleared_count"], status["pending_count"]) == (1, 1)

    async def test_every_account_response_path_serves_the_counts(self, api_client, db_session):
        """List, get, create and update. The last two used to return the
        schema's default zeros — "nothing waiting" about an account with rows
        waiting — which would have disabled Reconcile on the row an edit
        returned until the list was refetched."""
        budget = await create_budget(db_session, api_client.test_user)
        checking = await create_account(db_session, budget, "Harborstone Checking")
        await create_transaction(db_session, budget, checking, "-12.00", TODAY, approved=False)
        await create_transaction(db_session, budget, checking, "-40.00", TODAY, cleared="pending")
        await db_session.commit()
        expected = {
            "uncategorized_count": 1,
            "unapproved_count": 1,
            "pending_count": 1,
            "unreconciled_count": 1,
        }

        def served(row):
            return {k: row[k] for k in expected}

        listed = await api_client.get(f"/api/v1/{budget.id}/accounts")
        assert listed.status_code == 200, listed.text
        assert served(listed.json()[0]) == expected

        got = await api_client.get(f"/api/v1/accounts/{checking.id}")
        assert got.status_code == 200, got.text
        assert served(got.json()) == expected

        patched = await api_client.patch(
            f"/api/v1/accounts/{checking.id}", json={"note": "Joint account"}
        )
        assert patched.status_code == 200, patched.text
        assert served(patched.json()) == expected

        created = await api_client.post(
            f"/api/v1/{budget.id}/accounts",
            json={"name": "Cascade Point HYSA", "account_type": "savings"},
        )
        assert created.status_code == 201, created.text
        assert served(created.json()) == dict.fromkeys(expected, 0)
