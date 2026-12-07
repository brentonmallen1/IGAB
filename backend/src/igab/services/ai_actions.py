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

import logging
import uuid
from collections.abc import Mapping
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import actions as rules
from igab.db.models import AIAction, AIConversation
from igab.domain.exceptions import InvariantViolation
from igab.guide.wishlist import SaidWish
from igab.guide.wishlist_service import WishlistService
from igab.services.budget_service import BudgetService
from igab.services.budget_service_factory import budget_service_for
from igab.services.settings_service import SettingsService

log = logging.getLogger(__name__)


async def action_modes(settings: SettingsService) -> dict[str, rules.Mode]:
    """Each kind of change's mode, as this installation's settings have it."""
    stored = {key: await settings.get(key) for key in map(rules.setting_key, rules.KINDS)}
    return rules.read_modes(await settings.get(rules.SETTING_ENABLED), stored)


def decide_query(action_id: uuid.UUID, budget_id: uuid.UUID) -> Select[tuple[AIAction]]:
    """The read behind Confirm and Cancel: one proposal, in this budget, locked.

    A function of its own so the lock can be asserted without two connections
    racing in a test: it is the whole of what stops a double apply.
    """
    return (
        select(AIAction)
        .join(AIConversation, AIAction.conversation_id == AIConversation.id)
        .where(AIAction.id == action_id, AIConversation.budget_id == budget_id)
        .with_for_update(of=AIAction)
    )


class ActionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get_to_decide(self, action_id: uuid.UUID, budget_id: uuid.UUID) -> AIAction | None:
        """A proposal, held for whoever is about to confirm or cancel it.

        Scoped by budget, through the conversation it belongs to — and locked.
        Two people looking at the same shared chat can press Confirm in the
        same second; read without the lock both saw `pending` and both moved
        the money. The second now waits for the first to finish and reads
        what it decided. `populate_existing` because the session may already
        hold the row as it was before the wait.
        """
        result = await self.session.execute(
            decide_query(action_id, budget_id).execution_options(populate_existing=True)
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
        "cooling_days": params.get("cooling_days"),
        # A wish's vendor and tags; absent on a proposal stored before them.
        "vendor": params.get("vendor"),
        "tags": params.get("tags") or [],
        "note": params.get("wait_reason"),
        "url": params.get("url"),
        "description": params.get("notes"),
        "wish_id": params.get("wish_id"),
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
            await self._apply_unasked(action)
        await self.session.commit()
        return action

    async def _apply_unasked(self, action: AIAction) -> None:
        """Apply a proposal nobody will be asked about, or mark it failed.

        Inside a savepoint, and catching everything: this runs in the middle
        of an answer, on the session the rest of the turn's lookups use. An
        error that escaped would leave that transaction aborted and every
        later lookup failing, or leave half a change behind for the next
        commit to keep. Whatever goes wrong, the savepoint takes it back and
        the proposal is recorded as failed — nobody is there to press Confirm
        again, so it does not linger as pending.
        """
        try:
            async with self.session.begin_nested():
                await self.apply(
                    action,
                    budget_service_for(self.session, self.user_id),
                    self.user_id,
                    # Proposed and applied in the same moment, so the day the
                    # browser said it was when it asked is the day it is.
                    _proposed_on(action),
                )
            return
        except InvariantViolation as exc:
            reason = str(exc)
        except Exception:
            log.exception("ai: an unasked change could not be applied")
            reason = "It could not be applied."
        action.status = rules.FAILED
        action.error = reason
        action.batch_id = None
        action.decided_at = datetime.now(UTC)

    async def apply(
        self,
        action: AIAction,
        budgets: BudgetService,
        decided_by: uuid.UUID | None,
        today: date | None = None,
    ) -> None:
        """Write a pending proposal to the budget, as one undoable step.

        Raises `InvariantViolation` with the budget's own reason when the
        budget refuses it — a month since closed, an envelope since archived —
        and leaves the proposal pending: the guards run before anything is
        written, so nothing has changed and it can be confirmed again.

        ``today`` is the day it is being applied, in the person's own date.
        Only a new wish reads it: its cooling-off counts from the day it joins
        the list, and a card confirmed a week after it was proposed must not
        produce a "30-day" wait with seven days already gone.
        """
        if action.status != rules.PENDING:
            raise InvariantViolation("This has already been decided.")
        params = action.params
        if action.kind == "add_wish":
            batch_id, wish_id = await self._add_wish(params, budgets, decided_by, today)
            # The one thing written here after the proposal: which row it
            # became, so the card can open it. Reassigned, not mutated in
            # place — a JSONB column only notices a new dict.
            action.params = {**params, "wish_id": str(wish_id)}
        else:
            batch_id = await self._change_budget(action.kind, params, budgets)
        action.status = rules.APPLIED
        action.error = None
        action.batch_id = batch_id
        action.decided_by = decided_by
        action.decided_at = datetime.now(UTC)

    async def _add_wish(
        self,
        params: dict[str, Any],
        budgets: BudgetService,
        decided_by: uuid.UUID | None,
        today: date | None,
    ) -> tuple[uuid.UUID, uuid.UUID]:
        """Through `WishlistService.add_said`, the path the MCP's
        `add_wishlist_item` takes too — and `create` under it, the wishlist
        page's own, which is where the wishlist's switch is enforced.

        `vendor` and `tags` are read with ``get``: a proposal stored before
        they existed has neither, and still applies. Its price was always
        stored as ``amount``, the key every kind shares.

        Returns the change-log batch and the new wish's id."""
        wishlist = WishlistService(self.session, budget_service=budgets)
        added = await wishlist.add_said(
            self.budget_id,
            SaidWish(
                name=params["to_name"],
                price=Decimal(params["amount"]),
                vendor=params.get("vendor"),
                tags=tuple(params.get("tags") or ()),
                cooling_days=params.get("cooling_days"),
                wait_reason=params.get("wait_reason"),
                url=params.get("url"),
                notes=params.get("notes"),
            ),
            # Theirs: the chat is one person asking for their own wish.
            by=decided_by,
            today=today,
        )
        return added["item"]["change_batch"], added["item"]["id"]

    async def _change_budget(
        self, kind: str, params: dict[str, Any], budgets: BudgetService
    ) -> uuid.UUID:
        month = date.fromisoformat(params["month"])
        amount = Decimal(params["amount"])
        with budgets.changes.batch() as batch_id:
            if kind == "set_assigned":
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
        return batch_id

    async def cancel(self, action: AIAction, decided_by: uuid.UUID | None) -> None:
        if action.status != rules.PENDING:
            raise InvariantViolation("This has already been decided.")
        action.status = rules.CANCELLED
        action.decided_by = decided_by
        action.decided_at = datetime.now(UTC)


def _proposed_on(action: AIAction) -> date | None:
    raw = action.params.get("proposed_on")
    return date.fromisoformat(raw) if raw else None


def _optional_id(value: str | None) -> uuid.UUID | None:
    return uuid.UUID(value) if value else None
