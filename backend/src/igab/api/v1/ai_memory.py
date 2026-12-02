"""Reviewing what the assistant keeps, and making it forget.

Anyone on the budget can read the household's memory and delete from it: it
is theirs, and "forget that" has to work for whoever asks.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status

from igab.ai import memory as rules
from igab.api.route import CommitRoute
from igab.api.v1.schemas.ai_chat import MemoryListResponse, MemoryResponse
from igab.dependencies import BudgetAccess, CurrentUser, SessionDep, get_settings_service
from igab.services.ai_memory import MemoryService, memory_enabled, served
from igab.services.settings_service import SettingsService

router = APIRouter(route_class=CommitRoute)


@router.get("/{budget_id}/ai/memories", response_model=MemoryListResponse)
async def list_memories(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    settings: Annotated[SettingsService, Depends(get_settings_service)],
    search: Annotated[str | None, Query(max_length=200)] = None,
) -> MemoryListResponse:
    """Everything kept, most recently touched first. Listed even while
    memory is switched off: what was kept before is still there to review."""
    memory = MemoryService(session, budget_id=budget_id, user_id=current_user.id)
    rows = await memory.listing(search=search)
    names = await memory.names(rows)
    return MemoryListResponse(
        enabled=await memory_enabled(settings),
        limit=rules.LIMIT,
        memories=[MemoryResponse.model_validate(served(m, names)) for m in rows],
    )


@router.delete("/{budget_id}/ai/memories/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def forget_memory(
    budget_id: BudgetAccess,
    memory_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
) -> None:
    memory = MemoryService(session, budget_id=budget_id, user_id=current_user.id)
    found = await memory.get(memory_id)
    if found is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such memory")
    await memory.forget(found)


@router.delete("/{budget_id}/ai/memories", status_code=status.HTTP_204_NO_CONTENT)
async def forget_everything(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
) -> None:
    """Forget all of it, for this budget."""
    await MemoryService(session, budget_id=budget_id, user_id=current_user.id).forget_all()
