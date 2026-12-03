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


async def not_owned(
    session: AsyncSession, user_id: uuid.UUID, budget_ids: Iterable[uuid.UUID]
) -> set[uuid.UUID]:
    """Those of `budget_ids` that `user_id` does not own: budgets they only
    use, budgets they are not on, and ids that name no budget at all."""
    wanted = set(budget_ids)
    if not wanted:
        return set()
    owned = await session.execute(
        select(BudgetMember.budget_id).where(
            BudgetMember.user_id == user_id,
            BudgetMember.role == "owner",
            BudgetMember.budget_id.in_(wanted),
        )
    )
    return wanted - set(owned.scalars().all())
