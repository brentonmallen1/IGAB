"""Giving a new person budgets as they are added (`POST /users` with
`budget_ids`), and the member grant both that and sharing go through.

A new account used to arrive with no budgets at all: the person signed in to
an empty list, as if they had nothing to do with the household, and the only
way in was the Sharing item on a budget card's menu.
"""

import uuid

from sqlalchemy import select

from igab.db.models import BudgetMember, ChangeLog, User

from .factories import add_budget_member, create_budget, create_user
from .test_budget_membership import as_user


async def _members(db_session, budget_id):
    rows = await db_session.execute(
        select(BudgetMember.user_id, BudgetMember.role).where(BudgetMember.budget_id == budget_id)
    )
    return dict(rows.all())


async def _grants(db_session, budget_id, user_id):
    rows = await db_session.execute(
        select(ChangeLog).where(
            ChangeLog.budget_id == budget_id,
            ChangeLog.entity_type == "budget_member",
            ChangeLog.entity_id == user_id,
            ChangeLog.action == "create",
        )
    )
    return rows.scalars().all()


async def _user_by_email(db_session, email):
    rows = await db_session.execute(select(User).where(User.email == email))
    return rows.scalar_one_or_none()


class TestNewPersonWithBudgets:
    async def test_the_ticked_budgets_are_theirs_from_the_first_sign_in(
        self, db_session, api_client
    ):
        admin = api_client.test_user
        household = await create_budget(db_session, admin, "Household")
        trip = await create_budget(db_session, admin, "Trip fund")

        created = await api_client.post(
            "/api/v1/users",
            json={
                "email": "sam@example.com",
                "password": "longenough",
                "display_name": "Sam Rivera",
                "budget_ids": [str(household.id)],
            },
        )
        assert created.status_code == 201, created.text
        sam_id = uuid.UUID(created.json()["id"])

        assert (await _members(db_session, household.id))[sam_id] == "member"
        assert sam_id not in await _members(db_session, trip.id)

        sam = await db_session.get(User, sam_id)
        with as_user(sam):
            listed = await api_client.get("/api/v1/budgets")
        assert [b["name"] for b in listed.json()] == ["Household"]
        assert listed.json()[0]["role"] == "member"

        # Recorded like any other share, by the admin who added them.
        grants = await _grants(db_session, household.id, sam_id)
        assert len(grants) == 1
        assert grants[0].user_id == admin.id

    async def test_no_budgets_is_still_allowed(self, db_session, api_client):
        created = await api_client.post(
            "/api/v1/users",
            json={"email": "jane@example.com", "password": "longenough", "budget_ids": []},
        )
        assert created.status_code == 201, created.text

    async def test_the_same_budget_twice_is_one_membership(self, db_session, api_client):
        household = await create_budget(db_session, api_client.test_user, "Household")
        created = await api_client.post(
            "/api/v1/users",
            json={
                "email": "sam@example.com",
                "password": "longenough",
                "budget_ids": [str(household.id), str(household.id)],
            },
        )
        assert created.status_code == 201, created.text
        assert len(await _members(db_session, household.id)) == 2

    async def test_a_budget_the_admin_only_uses_refuses_and_adds_nobody(
        self, db_session, api_client
    ):
        other_owner = await create_user(db_session)
        theirs = await create_budget(db_session, other_owner, "Their budget")
        await add_budget_member(db_session, theirs, api_client.test_user, role="member")

        refused = await api_client.post(
            "/api/v1/users",
            json={
                "email": "sam@example.com",
                "password": "longenough",
                "budget_ids": [str(theirs.id)],
            },
        )
        assert refused.status_code == 403
        assert await _user_by_email(db_session, "sam@example.com") is None
        assert len(await _members(db_session, theirs.id)) == 2

    async def test_a_budget_the_admin_is_not_on_refuses(self, db_session, api_client):
        stranger = await create_user(db_session)
        theirs = await create_budget(db_session, stranger, "Not yours")
        refused = await api_client.post(
            "/api/v1/users",
            json={
                "email": "sam@example.com",
                "password": "longenough",
                "budget_ids": [str(theirs.id)],
            },
        )
        assert refused.status_code == 403
        assert await _user_by_email(db_session, "sam@example.com") is None

    async def test_an_unknown_budget_refuses(self, db_session, api_client):
        household = await create_budget(db_session, api_client.test_user, "Household")
        refused = await api_client.post(
            "/api/v1/users",
            json={
                "email": "sam@example.com",
                "password": "longenough",
                "budget_ids": [str(household.id), str(uuid.uuid4())],
            },
        )
        assert refused.status_code == 403
        assert await _user_by_email(db_session, "sam@example.com") is None
        # The good one in the same request was not granted either.
        assert len(await _members(db_session, household.id)) == 1

    async def test_a_non_admin_cannot_add_people_even_to_their_own_budget(
        self, db_session, api_client
    ):
        plain = await create_user(db_session)
        mine = await create_budget(db_session, plain, "Mine")
        with as_user(plain):
            refused = await api_client.post(
                "/api/v1/users",
                json={
                    "email": "sam@example.com",
                    "password": "longenough",
                    "budget_ids": [str(mine.id)],
                },
            )
        assert refused.status_code == 403


class TestSharingStillWorks:
    async def test_sharing_adds_a_member_and_records_who_shared(self, db_session, api_client):
        owner = api_client.test_user
        household = await create_budget(db_session, owner, "Household")
        sam = await create_user(db_session)

        added = await api_client.post(
            f"/api/v1/{household.id}/members", json={"user_id": str(sam.id)}
        )
        assert added.status_code == 201, added.text
        assert added.json()["role"] == "member"
        assert (await _members(db_session, household.id))[sam.id] == "member"

        grants = await _grants(db_session, household.id, sam.id)
        assert len(grants) == 1
        assert grants[0].user_id == owner.id

        again = await api_client.post(
            f"/api/v1/{household.id}/members", json={"user_id": str(sam.id)}
        )
        assert again.status_code == 409
