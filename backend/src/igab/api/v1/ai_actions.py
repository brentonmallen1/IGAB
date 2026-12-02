"""Deciding a change the assistant proposed: Confirm, and Cancel.

A proposal is made during a chat turn (`services/ai_actions.py`). These are
the two buttons on its card. Confirm is the only way a proposal in "ask" mode
ever reaches the budget, and it goes through the same `BudgetService` the
grid's own Move and Assign use, as the person who pressed it.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from igab.ai import actions as rules
from igab.api.route import CommitRoute
from igab.api.v1.schemas.ai_chat import ChatActionResponse
from igab.api.v1.schemas.base import ClientDated
from igab.db.models import AIAction
from igab.dependencies import (
    BudgetAccess,
    CurrentUser,
    SessionDep,
    get_budget_service,
    get_settings_service,
)
from igab.domain.exceptions import InvariantViolation
from igab.services.ai_actions import ActionRepository, ActionService, action_modes, served
from igab.services.budget_service import BudgetService
from igab.services.settings_service import SettingsService

router = APIRouter(route_class=CommitRoute)


async def _pending(session, action_id: uuid.UUID, budget_id: uuid.UUID) -> AIAction:
    action = await ActionRepository(session).get_to_decide(action_id, budget_id)
    if action is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such proposal")
    if action.status != rules.PENDING:
        # Two people looking at the same shared chat, or one double tap.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"This was already {action.status}.",
        )
    return action


def _service(session, budget_id: uuid.UUID, action: AIAction, modes) -> ActionService:
    return ActionService(
        session,
        budget_id=budget_id,
        conversation_id=action.conversation_id,
        user_id=action.asked_by,
        modes=modes,
    )


@router.post(
    "/{budget_id}/ai/actions/{action_id}/confirm",
    response_model=ChatActionResponse,
)
async def confirm_action(
    budget_id: BudgetAccess,
    action_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    budgets: Annotated[BudgetService, Depends(get_budget_service)],
    settings: Annotated[SettingsService, Depends(get_settings_service)],
    body: ClientDated | None = None,
) -> ChatActionResponse:
    """Apply a pending proposal, as one undoable step.

    Checked against the settings as they are *now*: a proposal made while a
    kind was allowed cannot be confirmed after the household switched it off.
    """
    action = await _pending(session, action_id, budget_id)
    modes = await action_modes(settings)
    if modes.get(action.kind, "never") == "never":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="The assistant is no longer allowed to make this kind of change. "
            "Turn it back on in System → AI, or make the change yourself.",
        )
    try:
        await _service(session, budget_id, action, modes).apply(
            action, budgets, current_user.id, body.client_today if body else None
        )
    except InvariantViolation as exc:
        # Still pending, and nothing was written: say why and let them retry.
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    await session.flush()
    return ChatActionResponse.model_validate(served(action))


@router.post(
    "/{budget_id}/ai/actions/{action_id}/cancel",
    response_model=ChatActionResponse,
)
async def cancel_action(
    budget_id: BudgetAccess,
    action_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
) -> ChatActionResponse:
    action = await _pending(session, action_id, budget_id)
    await _service(session, budget_id, action, {}).cancel(action, current_user.id)
    await session.flush()
    return ChatActionResponse.model_validate(served(action))
