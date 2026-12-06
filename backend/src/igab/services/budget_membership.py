"""Giving someone a budget: the one way a member row is added.

Two routes reach it: sharing a budget from its own member list
(`POST /{budget_id}/members`), and giving a new person budgets as they are
added (`POST /users` with `budget_ids`). Both insert the row and record it in
the change log the same way, so a grant made either way reads the same in the
budget's history.
"""

import uuid
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import BudgetMember
from igab.services.change_log import ChangeRecorder, snapshot


async def grant_member(
    session: AsyncSession, *, budget_id: uuid.UUID, user_id: uuid.UUID, actor_id: uuid.UUID
) -> BudgetMember:
    """Add `user_id` to the budget as a member, recorded as done by `actor_id`.

    The caller has already checked that the actor owns the budget and that the
    person is not a member yet.
    """
    member = BudgetMember(budget_id=budget_id, user_id=user_id, role="member")
    session.add(member)
    await session.flush()
    recorder = ChangeRecorder(session)
    recorder.actor_user_id = actor_id
    await recorder.record(
        budget_id=budget_id,
        entity_type="budget_member",
        entity_id=member.user_id,
        action="create",
        after=snapshot("budget_member", member),
    )
    return member


OWNER = "owner"


def is_owner(role: str | None) -> bool:
    """Whether a membership role may manage the budget's members and delete
    the budget. The one place that says so: the owner
    gate on routes (`dependencies.require_budget_owner`) and the check on
    giving a new person budgets both ask here."""
    return role == OWNER


def may_manage_connection(role: str | None, *, connected_it: bool) -> bool:
    """Whether a member may REMOVE a bank connection, or list the accounts
    the bank offers through it.

    Narrower than using it. Any member can sync, refetch and set the
    schedule — that is day-to-day use of the budget, and its being the
    connecting person's alone is what left a second member with a Sync
    button that answered "Connection not found". Removing the credential, or
    seeing every account at someone's bank including the ones they never
    brought into this budget, is the connecting person's call, or an owner's.

    One place: the guard on those routes
    (`dependencies.require_connection_manager`) and the `can_manage` the
    connection is served with both ask here.
    """
    return connected_it or is_owner(role)


async def roles_in(
    session: AsyncSession, user_id: uuid.UUID, budget_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, str]:
    """`user_id`'s role on each of `budget_ids` they are a member of. A budget
    they are not on, or an id that names no budget, is absent."""
    wanted = set(budget_ids)
    if not wanted:
        return {}
    rows = await session.execute(
        select(BudgetMember.budget_id, BudgetMember.role).where(
            BudgetMember.user_id == user_id, BudgetMember.budget_id.in_(wanted)
        )
    )
    return dict(rows.tuples().all())


async def not_owned(
    session: AsyncSession, user_id: uuid.UUID, budget_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Those of `budget_ids` that `user_id` does not own: budgets they only
    use, budgets they are not on, and ids that name no budget at all."""
    wanted = set(budget_ids)
    roles = await roles_in(session, user_id, wanted)
    return {b for b in wanted if not is_owner(roles.get(b))}
