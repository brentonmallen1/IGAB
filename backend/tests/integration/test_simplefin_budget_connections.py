"""A bank connection belongs to a budget, and every member can use it.

A connection used to be a row per USER: only the person who pasted the setup
token could list it, sync it or see why it failed. Sam Rivera, the second
member of Jane Doe's budget, saw the linked accounts and a Sync button that
answered "Connection not found" for a connection whose imports were in front
of him.

Now: any member syncs, refetches, changes the schedule and adds a bank. Two
things stay with the person who connected it, or a budget owner — removing
it, and listing every account the bank offers (which includes ones never
brought into this budget).

And with two banks in one budget, each run is about its own accounts: which
connection an account belongs to is stored, not guessed per run.
"""

from contextlib import contextmanager
from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import select

from igab.db.models import Account, SimpleFINConnection, Transaction
from igab.services.simplefin_service import SimpleFINService
from igab.utils.clock import today_utc

from .factories import (
    add_budget_member,
    create_account,
    create_budget,
    create_simplefin_connection,
    create_user,
    make_services,
)
from .fake_bridge import FakeBridge
from .test_budget_membership import as_user

HARBORSTONE = "ACT-harborstone"
SAPPHIRE = "ACT-sapphire"
HARBORSTONE_NAME = "HARBORSTONE EVERYDAY CHECKING"
SAPPHIRE_NAME = "SAPPHIRE VISA"

PATCH_DECRYPT = patch("igab.services.simplefin_service.decrypt", return_value="https://u:p@x.test")


def _ts(d: date) -> int:
    return int(datetime(d.year, d.month, d.day, 12, tzinfo=UTC).timestamp())


def bank_txn(txn_id: str, amount: str, *, account: str, days_ago: int = 3) -> dict:
    return {
        "id": txn_id,
        "account_id": account,
        "amount": amount,
        "payee": "CORNER MARKET",
        "description": "CORNER MARKET POS PURCHASE",
        "posted": _ts(date.today() - timedelta(days=days_ago)),
    }


class _Bridge(FakeBridge):
    """The fake bridge, able to exchange a setup token as well."""

    async def claim_access_url(self, setup_token: str) -> str:
        return f"https://u:p@bridge.test/{setup_token}"


def _bridge(*offered: str) -> _Bridge:
    """A feed offering the named accounts, one row each."""
    names = {HARBORSTONE: HARBORSTONE_NAME, SAPPHIRE: SAPPHIRE_NAME}
    return _Bridge(
        [bank_txn(f"{a}-1", "-42.00", account=a) for a in offered],
        names={a: names[a] for a in offered},
    )


def _service(db_session, bridge: FakeBridge) -> SimpleFINService:
    services = make_services(db_session)
    svc = SimpleFINService(
        session=services.session,
        repo=services.simplefin_repo,
        account_repo=services.account_repo,
        txn_repo=services.transaction_repo,
        txn_service=services.transactions,
        matching_service=services.matching,
    )
    svc.client = bridge
    return svc


@contextmanager
def _serving(svc: SimpleFINService):
    """The API's service is this one, talking to the fake bridge."""
    from igab.dependencies import get_simplefin_service
    from igab.main import app

    app.dependency_overrides[get_simplefin_service] = lambda: svc
    try:
        with PATCH_DECRYPT:
            yield
    finally:
        app.dependency_overrides.pop(get_simplefin_service, None)


async def _rows(db_session, account: Account) -> list[Transaction]:
    result = await db_session.execute(
        select(Transaction).where(
            Transaction.account_id == account.id,
            Transaction.is_deleted == False,  # noqa: E712
        )
    )
    return list(result.scalars().all())


@pytest.fixture
async def home(api_client, db_session):
    """Jane Doe's budget (she is signed in, and owns it), shared with Sam
    Rivera as a member. Jane connected the bank; it serves the checking
    account."""
    jane = api_client.test_user
    sam = await create_user(db_session)
    budget = await create_budget(db_session, jane)
    await add_budget_member(db_session, budget, sam)
    checking = await create_account(
        db_session, budget, "Harborstone Checking", simplefin_account_id=HARBORSTONE
    )
    checking.simplefin_account_name = HARBORSTONE_NAME
    conn = await create_simplefin_connection(db_session, jane, budget)
    checking.simplefin_connection_id = conn.id
    await db_session.flush()
    budget.jane, budget.sam, budget.checking, budget.conn = jane, sam, checking, conn
    return budget


# ── Any member uses it ───────────────────────────────────────────────────────


class TestAMemberUsesTheBudgetsBank:
    async def test_the_member_sees_the_same_list(self, api_client, home):
        with as_user(home.sam):
            r = await api_client.get(
                "/api/v1/simplefin/connections", params={"budget_id": str(home.id)}
            )
        assert r.status_code == 200, r.text
        [served] = r.json()
        assert served["id"] == str(home.conn.id)
        assert served["budget_id"] == str(home.id)
        assert served["user_id"] == str(home.jane.id), "Jane is still who connected it"

    async def test_the_member_syncs_it(self, api_client, db_session, home):
        """The bug as reported: "Connection not found"."""
        with _serving(_service(db_session, _bridge(HARBORSTONE))), as_user(home.sam):
            r = await api_client.post(f"/api/v1/simplefin/connections/{home.conn.id}/sync")
        assert r.status_code == 200, r.text
        assert r.json()["imported"] == 1
        assert len(await _rows(db_session, home.checking)) == 1

    async def test_the_member_syncs_all(self, api_client, db_session, home):
        with _serving(_service(db_session, _bridge(HARBORSTONE))), as_user(home.sam):
            r = await api_client.post(f"/api/v1/{home.id}/simplefin/sync-all")
        assert r.status_code == 200, r.text
        assert [c["connection_id"] for c in r.json()["connections"]] == [str(home.conn.id)]

    async def test_the_member_refetches_an_account(self, api_client, db_session, home):
        bridge = _bridge(HARBORSTONE)
        with _serving(_service(db_session, bridge)), as_user(home.sam):
            r = await api_client.post(f"/api/v1/accounts/{home.checking.id}/simplefin-refetch")
        assert r.status_code == 200, r.text
        assert bridge.filters == [(HARBORSTONE,)]

    async def test_the_member_sets_the_schedule(self, api_client, home):
        with as_user(home.sam):
            r = await api_client.put(
                f"/api/v1/simplefin/connections/{home.conn.id}", json={"sync_hours": [7, 19]}
            )
        assert r.status_code == 200, r.text
        assert r.json()["sync_hours"] == [7, 19]

    async def test_the_member_reads_its_quota(self, api_client, home):
        with as_user(home.sam):
            r = await api_client.get(f"/api/v1/simplefin/connections/{home.conn.id}/status")
        assert r.status_code == 200, r.text

    async def test_the_member_connects_a_second_bank_and_manages_that_one(
        self, api_client, db_session, home
    ):
        with (
            _serving(_service(db_session, _bridge())),
            patch("igab.services.simplefin_service.require_configured"),
            patch("igab.services.simplefin_service.encrypt", side_effect=lambda url: url),
            as_user(home.sam),
        ):
            r = await api_client.post(
                "/api/v1/simplefin/setup",
                params={"budget_id": str(home.id)},
                json={"setup_token": "sams-token"},
            )
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["budget_id"] == str(home.id)
        assert body["user_id"] == str(home.sam.id)
        assert body["can_manage"] is True, "he connected it"


# ── Two things stay with whoever connected it, or an owner ───────────────────


class TestManaging:
    async def test_can_manage_is_served_per_person(self, api_client, home):
        params = {"budget_id": str(home.id)}
        [as_jane] = (await api_client.get("/api/v1/simplefin/connections", params=params)).json()
        with as_user(home.sam):
            [as_sam] = (await api_client.get("/api/v1/simplefin/connections", params=params)).json()
        assert as_jane["can_manage"] is True
        assert as_sam["can_manage"] is False

    async def test_a_member_cannot_remove_someone_elses_bank(self, api_client, db_session, home):
        with as_user(home.sam):
            r = await api_client.delete(f"/api/v1/simplefin/connections/{home.conn.id}")
        assert r.status_code == 403, r.text
        assert await db_session.get(SimpleFINConnection, home.conn.id) is not None

    async def test_a_member_cannot_list_every_account_the_bank_offers(
        self, api_client, db_session, home
    ):
        bridge = _bridge(HARBORSTONE, SAPPHIRE)
        with _serving(_service(db_session, bridge)), as_user(home.sam):
            r = await api_client.get(f"/api/v1/simplefin/connections/{home.conn.id}/accounts")
        assert r.status_code == 403, r.text
        assert bridge.listings == 0, "refused before the bridge was asked"

    async def test_whoever_connected_it_lists_them(self, api_client, db_session, home):
        bridge = _bridge(HARBORSTONE, SAPPHIRE)
        with _serving(_service(db_session, bridge)):
            r = await api_client.get(f"/api/v1/simplefin/connections/{home.conn.id}/accounts")
        assert r.status_code == 200, r.text
        assert {a["id"] for a in r.json()} == {HARBORSTONE, SAPPHIRE}

    async def test_an_owner_removes_a_bank_someone_else_connected(
        self, api_client, db_session, home
    ):
        sams = await create_simplefin_connection(db_session, home.sam, home)
        await db_session.flush()
        r = await api_client.delete(f"/api/v1/simplefin/connections/{sams.id}")
        assert r.status_code == 204, r.text

    async def test_whoever_connected_it_removes_it_without_being_an_owner(
        self, api_client, db_session, home
    ):
        sams = await create_simplefin_connection(db_session, home.sam, home)
        await db_session.flush()
        with as_user(home.sam):
            r = await api_client.delete(f"/api/v1/simplefin/connections/{sams.id}")
        assert r.status_code == 204, r.text


# ── Outside the budget, nothing ──────────────────────────────────────────────


class TestOutsideTheBudget:
    @pytest.fixture
    async def riley(self, db_session):
        riley = await create_user(db_session)
        await create_budget(db_session, riley, "Riley's own")
        return riley

    async def test_cannot_list_it(self, api_client, home, riley):
        with as_user(riley):
            r = await api_client.get(
                "/api/v1/simplefin/connections", params={"budget_id": str(home.id)}
            )
        assert r.status_code == 404

    @pytest.mark.parametrize(
        "method,path",
        [
            ("post", "/sync"),
            ("get", "/status"),
            ("get", "/accounts"),
            ("delete", ""),
        ],
    )
    async def test_cannot_reach_it(self, api_client, home, riley, method, path):
        with as_user(riley):
            r = await getattr(api_client, method)(
                f"/api/v1/simplefin/connections/{home.conn.id}{path}"
            )
        assert r.status_code == 404, "not 403: it does not say the connection exists"

    async def test_cannot_change_its_schedule(self, api_client, home, riley):
        with as_user(riley):
            r = await api_client.put(
                f"/api/v1/simplefin/connections/{home.conn.id}", json={"sync_hours": [3]}
            )
        assert r.status_code == 404


# ── Linking names the connection, from this budget only ──────────────────────


class TestLinking:
    async def test_a_link_names_its_connection(self, api_client, db_session, home):
        card = await create_account(db_session, home, "Sapphire Visa")
        await db_session.flush()
        r = await api_client.post(
            f"/api/v1/accounts/{card.id}/link-simplefin",
            json={
                "simplefin_account_id": SAPPHIRE,
                "simplefin_account_name": SAPPHIRE_NAME,
                "connection_id": str(home.conn.id),
            },
        )
        assert r.status_code == 204, r.text
        await db_session.refresh(card)
        assert card.simplefin_connection_id == home.conn.id

    async def test_another_budgets_connection_is_refused(self, api_client, db_session, home):
        """Even Jane's own: its runs write into the budget it serves, and a
        link to it would have them writing here."""
        elsewhere = await create_budget(db_session, home.jane, "Elsewhere")
        theirs = await create_simplefin_connection(db_session, home.jane, elsewhere)
        card = await create_account(db_session, home, "Sapphire Visa")
        await db_session.flush()
        r = await api_client.post(
            f"/api/v1/accounts/{card.id}/link-simplefin",
            json={
                "simplefin_account_id": SAPPHIRE,
                "simplefin_account_name": SAPPHIRE_NAME,
                "connection_id": str(theirs.id),
            },
        )
        assert r.status_code == 404, r.text
        await db_session.refresh(card)
        assert card.simplefin_account_id is None

    async def test_unlinking_forgets_the_connection(self, api_client, db_session, home):
        r = await api_client.delete(f"/api/v1/accounts/{home.checking.id}/link-simplefin")
        assert r.status_code == 204, r.text
        await db_session.refresh(home.checking)
        assert home.checking.simplefin_connection_id is None


# ── One account: sync or refetch asks the account's own connection ──────────


@pytest.fixture(params=["simplefin-sync", "simplefin-refetch"])
def one_account(request) -> str:
    """Both one-account requests resolve the connection the same way."""
    return request.param


class TestOneAccount:
    async def test_an_unlinked_account_is_refused(self, api_client, db_session, home, one_account):
        card = await create_account(db_session, home, "Sapphire Visa")
        await db_session.flush()
        r = await api_client.post(f"/api/v1/accounts/{card.id}/{one_account}")
        assert r.status_code == 400, r.text

    async def test_with_one_connection_an_unnamed_account_is_its(
        self, api_client, db_session, home, one_account
    ):
        home.checking.simplefin_connection_id = None
        await db_session.flush()
        bridge = _bridge(HARBORSTONE)
        with _serving(_service(db_session, bridge)):
            r = await api_client.post(f"/api/v1/accounts/{home.checking.id}/{one_account}")
        assert r.status_code == 200, r.text
        await db_session.refresh(home.checking)
        assert home.checking.simplefin_connection_id == home.conn.id

    async def test_with_two_an_unnamed_account_is_not_guessed(
        self, api_client, db_session, home, one_account
    ):
        await create_simplefin_connection(db_session, home.sam, home)
        home.checking.simplefin_connection_id = None
        await db_session.flush()
        bridge = _bridge(HARBORSTONE)
        with _serving(_service(db_session, bridge)):
            r = await api_client.post(f"/api/v1/accounts/{home.checking.id}/{one_account}")
        assert r.status_code == 409, r.text
        assert "Sync All" in r.json()["detail"]
        assert bridge.requests == [], "nothing was asked of either bank"

    async def test_it_asks_the_accounts_connection_not_the_first_listed(
        self, api_client, db_session, home, one_account
    ):
        """The page used to send whichever connection it had listed first."""
        second = await create_simplefin_connection(db_session, home.sam, home)
        card = await create_account(
            db_session, home, "Sapphire Visa", simplefin_account_id=SAPPHIRE
        )
        card.simplefin_connection_id = second.id
        await db_session.flush()
        with _serving(_service(db_session, _bridge(SAPPHIRE))):
            r = await api_client.post(f"/api/v1/accounts/{card.id}/{one_account}")
        assert r.status_code == 200, r.text
        await db_session.refresh(second)
        await db_session.refresh(home.conn)
        assert second.account_requests_today == 1
        assert home.conn.last_request_date is None, "the first bank was never asked"


# ── Two banks in one budget: each run is about its own accounts ──────────────


@pytest.fixture
async def two_banks(db_session):
    """One budget, two connections: the checking account is the first's,
    the card the second's."""
    jane = await create_user(db_session)
    budget = await create_budget(db_session, jane)
    first = await create_simplefin_connection(db_session, jane, budget)
    second = await create_simplefin_connection(db_session, jane, budget)
    first.created_at = datetime(2026, 8, 1, tzinfo=UTC)  # the budget's oldest
    checking = await create_account(
        db_session, budget, "Harborstone Checking", simplefin_account_id=HARBORSTONE
    )
    checking.simplefin_account_name = HARBORSTONE_NAME
    checking.simplefin_connection_id = first.id
    card = await create_account(db_session, budget, "Sapphire Visa", simplefin_account_id=SAPPHIRE)
    card.simplefin_account_name = SAPPHIRE_NAME
    card.simplefin_connection_id = second.id
    await db_session.flush()
    budget.first, budget.second, budget.checking, budget.card = first, second, checking, card
    return budget


class TestTwoBanks:
    async def test_a_run_imports_only_into_its_own_accounts(self, db_session, two_banks):
        """Even when its feed carries a row under the other bank's account
        id — a run takes only its own connection's accounts."""
        svc = _service(db_session, _bridge(HARBORSTONE, SAPPHIRE))
        with PATCH_DECRYPT:
            result = await svc.sync(two_banks.first.id)

        assert result["imported"] == 1
        assert len(await _rows(db_session, two_banks.checking)) == 1
        assert await _rows(db_session, two_banks.card) == []
        await db_session.refresh(two_banks.card)
        assert two_banks.card.simplefin_connection_id == two_banks.second.id

    async def test_the_other_banks_account_is_not_reported_broken(self, db_session, two_banks):
        """With two banks connected each run used to report the other's
        accounts as broken links."""
        svc = _service(db_session, _bridge(HARBORSTONE))
        with PATCH_DECRYPT:
            result = await svc.sync(two_banks.first.id)

        assert result.get("orphaned_links") in (None, [])

    async def test_an_unnamed_account_goes_to_the_connection_that_offers_it(
        self, db_session, two_banks
    ):
        two_banks.card.simplefin_connection_id = None
        await db_session.flush()

        with PATCH_DECRYPT:
            # The first bank does not carry the card: it is not claimed…
            await _service(db_session, _bridge(HARBORSTONE)).sync(two_banks.first.id)
            await db_session.refresh(two_banks.card)
            assert two_banks.card.simplefin_connection_id is None
            # …the second does, and from then on it is the second's.
            await _service(db_session, _bridge(SAPPHIRE)).sync(two_banks.second.id)

        await db_session.refresh(two_banks.card)
        assert two_banks.card.simplefin_connection_id == two_banks.second.id
        assert len(await _rows(db_session, two_banks.card)) == 1

    async def test_an_account_no_bank_offers_is_reported_once_by_the_oldest(
        self, db_session, two_banks
    ):
        two_banks.card.simplefin_connection_id = None
        await db_session.flush()

        with PATCH_DECRYPT:
            by_oldest = await _service(db_session, _bridge(HARBORSTONE)).sync(two_banks.first.id)
            two_banks.checking.simplefin_connection_id = two_banks.second.id
            await db_session.flush()
            by_newer = await _service(db_session, _bridge(HARBORSTONE)).sync(two_banks.second.id)

        assert [o["account_id"] for o in by_oldest["orphaned_links"]] == [str(two_banks.card.id)]
        assert not by_newer.get("orphaned_links")

    async def test_an_unnamed_account_is_never_relinked_by_name(self, db_session, two_banks):
        """Two banks each calling an account "SAPPHIRE VISA" is an exact name
        match that means nothing: the account may be the other bank's."""
        two_banks.card.simplefin_connection_id = None
        await db_session.flush()
        reissued = _Bridge(
            [
                bank_txn("h-1", "-42.00", account=HARBORSTONE),
                bank_txn("n-1", "-18.00", account="ACT-other-card"),
            ],
            names={HARBORSTONE: HARBORSTONE_NAME, "ACT-other-card": SAPPHIRE_NAME},
        )
        with PATCH_DECRYPT:
            result = await _service(db_session, reissued).sync(two_banks.first.id)

        await db_session.refresh(two_banks.card)
        assert two_banks.card.simplefin_account_id == SAPPHIRE, "left for a person"
        [orphan] = result["orphaned_links"]
        assert orphan["suggested_feed_id"] == "ACT-other-card", "but suggested"

    async def test_its_own_account_still_relinks_by_name(self, db_session, two_banks):
        """The guard is about whose account it is, not a switch-off."""
        reissued = _Bridge(
            [bank_txn("h-1", "-42.00", account="ACT-harborstone-new")],
            names={"ACT-harborstone-new": HARBORSTONE_NAME},
        )
        with PATCH_DECRYPT:
            await _service(db_session, reissued).sync(two_banks.first.id)

        await db_session.refresh(two_banks.checking)
        assert two_banks.checking.simplefin_account_id == "ACT-harborstone-new"


# ── The sole connection takes what names none ────────────────────────────────


class TestTheSoleConnection:
    async def test_setting_up_the_first_bank_claims_the_linked_accounts(self, db_session):
        jane = await create_user(db_session)
        budget = await create_budget(db_session, jane)
        checking = await create_account(
            db_session, budget, "Harborstone Checking", simplefin_account_id=HARBORSTONE
        )
        await db_session.flush()
        svc = _service(db_session, _bridge())
        with (
            patch("igab.services.simplefin_service.require_configured"),
            patch("igab.services.simplefin_service.encrypt", side_effect=lambda url: url),
        ):
            conn = await svc.setup(budget.id, jane.id, "token")

        await db_session.refresh(checking)
        assert checking.simplefin_connection_id == conn.id

    async def test_a_second_bank_claims_nothing(self, db_session, two_banks):
        two_banks.card.simplefin_connection_id = None
        await db_session.flush()
        svc = _service(db_session, _bridge())
        with (
            patch("igab.services.simplefin_service.require_configured"),
            patch("igab.services.simplefin_service.encrypt", side_effect=lambda url: url),
        ):
            await svc.setup(two_banks.id, two_banks.user_id, "token")

        await db_session.refresh(two_banks.card)
        assert two_banks.card.simplefin_connection_id is None

    async def test_removing_one_of_two_leaves_its_accounts_to_the_other(
        self, db_session, two_banks
    ):
        await _service(db_session, _bridge()).delete(two_banks.second.id)

        await db_session.refresh(two_banks.card)
        assert two_banks.card.simplefin_account_id == SAPPHIRE, "the bank id is kept"
        assert two_banks.card.simplefin_connection_id == two_banks.first.id


# ── One access URL, one daily allowance ──────────────────────────────────────


class TestSharedQuota:
    """The migration cloned a connection once per budget it served. The
    bridge counts per access URL, so the clones spend one allowance."""

    @pytest.fixture
    async def clones(self, db_session):
        jane = await create_user(db_session)
        home = await create_budget(db_session, jane, "Home")
        cabin = await create_budget(db_session, jane, "Cabin")
        here = await create_simplefin_connection(db_session, jane, home)
        there = await create_simplefin_connection(db_session, jane, cabin)
        there.access_url_encrypted = here.access_url_encrypted
        for budget in (home, cabin):
            account = await create_account(
                db_session, budget, "Harborstone Checking", simplefin_account_id=HARBORSTONE
            )
            account.simplefin_connection_id = here.id if budget is home else there.id
        await db_session.flush()
        return here, there

    async def test_a_run_on_one_counts_on_both(self, db_session, clones):
        here, there = clones
        with PATCH_DECRYPT:
            await _service(db_session, _bridge(HARBORSTONE)).sync(here.id)

        await db_session.refresh(there)
        assert there.last_request_date == today_utc()
        assert there.global_requests_today == 1

    async def test_spent_on_one_is_spent_on_the_other(self, db_session, clones):
        from igab.integrations.simplefin.limits import GLOBAL_DAILY_LIMIT

        here, there = clones
        here.last_request_date = today_utc()
        here.global_requests_today = GLOBAL_DAILY_LIMIT - 1
        there.last_request_date = today_utc()
        there.global_requests_today = GLOBAL_DAILY_LIMIT - 1
        await db_session.flush()

        with PATCH_DECRYPT:
            first = await _service(db_session, _bridge(HARBORSTONE)).sync(here.id)
            second = await _service(db_session, _bridge(HARBORSTONE)).sync(there.id)

        assert first.get("error") is None
        assert "limit" in (second.get("error") or "")

    async def test_separate_setups_do_not_share(self, db_session, two_banks):
        with PATCH_DECRYPT:
            await _service(db_session, _bridge(HARBORSTONE)).sync(two_banks.first.id)

        await db_session.refresh(two_banks.second)
        assert two_banks.second.last_request_date is None
