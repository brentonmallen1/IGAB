"""Building a `BudgetService` where there is no request to build it from."""

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from igab.repositories.account_repo import AccountRepository
from igab.repositories.budget_move_repo import BudgetMoveRepository
from igab.repositories.category_repo import (
    BudgetAssignmentRepository,
    CategoryGroupRepository,
    CategoryRepository,
)
from igab.repositories.import_anchor_repo import ImportAnchorRepository
from igab.repositories.snapshot_repo import SnapshotRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.budget_service import BudgetService


def budget_service_for(session: AsyncSession, actor: uuid.UUID | None = None) -> BudgetService:
    """A fully wired `BudgetService` on a session, outside a request.

    The request path gets one from `dependencies.get_budget_service`, which
    takes its repositories from FastAPI so a test can replace them. This is
    for everything with no request to take them from: the chat's lookups, and
    a change applied while an answer streams.

    The only such builder: `guide.detection.budget_service_from`, which the
    Guide, the wishlist and the integrity checks use, delegates here.

    Everything that factory wires is wired here. The chat's lookups used to
    build their own without the move audit trail or the import anchor, so on
    a budget started from an import the assistant read figures the grid does
    not show; `test_ai_actions_api.py` holds the two to the same wiring.
    """
    service = BudgetService(
        AccountRepository(session),
        CategoryRepository(session),
        CategoryGroupRepository(session),
        BudgetAssignmentRepository(session),
        TransactionRepository(session),
        move_repo=BudgetMoveRepository(session),
        snapshot_repo=SnapshotRepository(session),
        anchor_repo=ImportAnchorRepository(session),
    )
    service.changes.actor_user_id = actor
    return service
