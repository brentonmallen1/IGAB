"""Proposing a change in a chat, and applying one.

The rules are in `ai/actions.py`. This is the part with a database in it: a
proposal becomes a row, and a row becomes a write to the budget — through
`BudgetService`, the same methods the grid's own Move and Assign call, so a
change made from the chat obeys every rule a change made by hand does and
undoes the same way.

**One apply.** Confirming a card and a setting that applies without asking
both end in `ActionService.apply`. Two paths to the ledger would be two sets
of guards.
"""

import uuid
from collections.abc import Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import actions as rules
from igab.db.models import AIAction
from igab.domain.exceptions import InvariantViolation
from igab.services.budget_service import BudgetService
from igab.services.settings_service import SettingsService


async def action_modes(settings: SettingsService) -> dict[str, rules.Mode]:
    """Each kind of change's mode, as this installation's settings have it."""
    stored = {key: await settings.get(key) for key in map(rules.setting_key, rules.KINDS)}
    return rules.read_modes(await settings.get(rules.SETTING_ENABLED), stored)


def full_budget_service(session: AsyncSession, actor: uuid.UUID | None) -> BudgetService:
    """A `BudgetService` that can write, outside a request.

    The request path gets one from `dependencies.get_budget_service`; a change
    applied while an answer streams has no request to get it from. Everything
    that factory wires is wired here — the move audit trail and the import
    anchor in particular, which the read-only tool context leaves out —
    and `test_ai_actions.py` holds the two to the same set.
    """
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


class ActionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get(self, action_id: uuid.UUID, budget_id: uuid.UUID) -> AIAction | None:
        """Scoped by budget, through the conversation it belongs to."""
        from igab.db.models import AIConversation

        result = await self.session.execute(
            select(AIAction)
            .join(AIConversation, AIAction.conversation_id == AIConversation.id)
            .where(AIAction.id == action_id, AIConversation.budget_id == budget_id)
        )
        return result.scalar_one_or_none()

    async def for_conversation(self, conversation_id: uuid.UUID) -> list[AIAction]:
        rows = await self.session.execute(
            select(AIAction)
            .where(AIAction.conversation_id == conversation_id)
            .order_by(AIAction.created_at, AIAction.id)
        )
        return list(rows.scalars().all())

    async def confirmed_before(self, conversation_id: uuid.UUID, kind: str) -> bool:
        """Whether a person has confirmed this kind of change in this chat."""
        found = await self.session.scalar(
            select(AIAction.id)
            .where(
                AIAction.conversation_id == conversation_id,
                AIAction.kind == kind,
                AIAction.status == rules.APPLIED,
                AIAction.auto == False,  # noqa: E712
            )
            .limit(1)
        )
        return found is not None

    async def attach(self, action_ids: list[uuid.UUID], message_id: uuid.UUID) -> None:
        """Say which answer these proposals were made in."""
        if not action_ids:
            return
        rows = await self.session.execute(select(AIAction).where(AIAction.id.in_(action_ids)))
        for action in rows.scalars().all():
            action.message_id = message_id


def served(action: AIAction) -> dict[str, Any]:
    """A proposal as the panel and the stream carry it.

    Facts, not a sentence: the card words them with the person's own money
    format. Ids of envelopes stay behind — the names are what was agreed to.
    """
    params = action.params
    return {
        "id": str(action.id),
        "kind": action.kind,
        "status": action.status,
        "auto": action.auto,
        "amount": params["amount"],
        "month": params["month"],
        "from_name": params.get("from_name"),
        "to_name": params.get("to_name"),
        "previous": params.get("previous"),
        "error": action.error,
        "batch_id": str(action.batch_id) if action.batch_id else None,
    }


class ActionService:
    """Proposals for one conversation, on behalf of one person."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        budget_id: uuid.UUID,
        conversation_id: uuid.UUID,
        user_id: uuid.UUID | None,
        modes: Mapping[str, str],
    ) -> None:
        self.session = session
        self.repo = ActionRepository(session)
        self.budget_id = budget_id
        self.conversation_id = conversation_id
        self.user_id = user_id
        self.modes = modes

    async def propose(self, kind: str, params: dict[str, Any]) -> AIAction | None:
        """Record a proposal and, where the kind's setting says so, apply it.

        Returns None when the kind is not allowed at all — the caller tells
        the model so. The row is committed here: the answer is still
        streaming, and Confirm has to find it the moment the card appears.
        """
        mode = self.modes.get(kind, "never")
        decision = rules.decide(
            mode, confirmed_before=await self.repo.confirmed_before(self.conversation_id, kind)
        )
        if decision == "refuse":
            return None
        action = AIAction(
            conversation_id=self.conversation_id,
            kind=kind,
            params=params,
            status=rules.PENDING,
            asked_by=self.user_id,
        )
        self.session.add(action)
        await self.session.flush()
        if decision == "apply":
            action.auto = True
            try:
                await self.apply(
                    action, full_budget_service(self.session, self.user_id), self.user_id
                )
            except InvariantViolation as exc:
                # Nobody is there to press Confirm again, so this one is over.
                action.status = rules.FAILED
                action.error = str(exc)
                action.decided_at = datetime.now(UTC)
        await self.session.commit()
        return action

    async def apply(
        self, action: AIAction, budgets: BudgetService, decided_by: uuid.UUID | None
    ) -> None:
        """Write a pending proposal to the budget, as one undoable step.

        Raises `InvariantViolation` with the budget's own reason when the
        budget refuses it — a month since closed, an envelope since archived —
        and leaves the proposal pending: the guards run before anything is
        written, so nothing has changed and it can be confirmed again.
        """
        if action.status != rules.PENDING:
            raise InvariantViolation("This has already been decided.")
        params = action.params
        month = date.fromisoformat(params["month"])
        amount = Decimal(params["amount"])
        with budgets.changes.batch() as batch_id:
            if action.kind == "set_assigned":
                await budgets.set_assignment(
                    self.budget_id, uuid.UUID(params["to_category_id"]), month, amount
                )
            else:
                await budgets.move_money(
                    self.budget_id,
                    _optional_id(params.get("from_category_id")),
                    _optional_id(params.get("to_category_id")),
                    amount,
                    month,
                )
        action.status = rules.APPLIED
        action.error = None
        action.batch_id = batch_id
        action.decided_by = decided_by
        action.decided_at = datetime.now(UTC)

    async def cancel(self, action: AIAction, decided_by: uuid.UUID | None) -> None:
        if action.status != rules.PENDING:
            raise InvariantViolation("This has already been decided.")
        action.status = rules.CANCELLED
        action.decided_by = decided_by
        action.decided_at = datetime.now(UTC)


def _optional_id(value: str | None) -> uuid.UUID | None:
    return uuid.UUID(value) if value else None
