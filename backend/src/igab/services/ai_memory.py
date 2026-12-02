"""Keeping, finding and forgetting what the household told the assistant.

The rules are in `ai/memory.py`. This is the part with a database in it.
"""

import logging
import uuid
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import memory as rules
from igab.ai.people import person_name
from igab.db.models import AIMemory, User
from igab.services.settings_service import SettingsService

log = logging.getLogger(__name__)


async def memory_enabled(settings: SettingsService) -> bool:
    return (await settings.get(rules.SETTING_ENABLED) or "true").lower() == "true"


def served(memory: AIMemory, names: Mapping[uuid.UUID, str]) -> dict[str, Any]:
    """A memory as the panel, the stream and the Memory tab carry it."""
    return {
        "id": str(memory.id),
        "kind": memory.kind,
        "text": memory.text,
        "amount": str(memory.amount) if memory.amount is not None else None,
        "decision": memory.decision,
        "note": memory.note,
        "url": memory.url,
        "user_id": str(memory.user_id) if memory.user_id else None,
        "user_name": names.get(memory.user_id) if memory.user_id else None,
        "created_at": memory.created_at,
        "updated_at": memory.updated_at,
    }


class MemoryService:
    """One budget's memory, on behalf of whoever is talking."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        budget_id: uuid.UUID,
        user_id: uuid.UUID | None,
        said: Sequence[str] = (),
    ) -> None:
        self.session = session
        self.budget_id = budget_id
        self.user_id = user_id
        #: What the person has typed in this conversation. A memory has to be
        #: mostly made of it (`rules.their_words`); empty everywhere a memory
        #: is only read.
        self.said = said

    async def names(self, memories: list[AIMemory]) -> dict[uuid.UUID, str]:
        """What to call whoever each of these came from."""
        ids = {m.user_id for m in memories if m.user_id}
        if not ids:
            return {}
        rows = await self.session.execute(
            select(User.id, User.display_name, User.email).where(User.id.in_(ids))
        )
        return {uid: person_name(name, email) for uid, name, email in rows.all()}

    async def listing(
        self, *, search: str | None = None, limit: int = rules.LIMIT
    ) -> list[AIMemory]:
        """Memories, most recently touched first."""
        query = select(AIMemory).where(AIMemory.budget_id == self.budget_id)
        # Every word, anywhere, in any order: "desk standing" finds the
        # standing desk. One substring for the whole phrase did not.
        for word in (search or "").split():
            like = f"%{_escape(word)}%"
            query = query.where(
                or_(AIMemory.text.ilike(like, escape="\\"), AIMemory.note.ilike(like, escape="\\"))
            )
        rows = await self.session.execute(
            query.order_by(AIMemory.updated_at.desc(), AIMemory.id).limit(limit)
        )
        return list(rows.scalars().all())

    async def count(self) -> int:
        total = await self.session.scalar(
            select(func.count()).select_from(AIMemory).where(AIMemory.budget_id == self.budget_id)
        )
        return int(total or 0)

    async def for_prompt(self) -> tuple[list[rules.Memory], int]:
        """The newest few, as the prompt words them, and how many more exist."""
        rows = await self.listing(limit=rules.IN_PROMPT)
        names = await self.names(rows)
        shown = [
            rules.Memory(
                kind=m.kind,
                text=m.text,
                by=names.get(m.user_id) if m.user_id else None,
                on=m.updated_at.date(),
                amount=m.amount,
                decision=m.decision,
                note=m.note,
                url=m.url,
            )
            for m in rows
        ]
        return shown, max(0, await self.count() - len(rows))

    async def keep(self, fields: Mapping[str, Any], amount: Decimal | None) -> AIMemory | None:
        """Remember something, or bring what is already remembered up to date.

        The same thing said again is one memory, not two: deciding to wait on
        the desk and then buying it leaves one line that says it was bought.
        Committed here, mid-answer, like a proposal — the Forget button on
        the card has to find it the moment the card appears.

        None when it could not be written. Inside a savepoint, and catching
        everything, for the reason `ActionService._apply_unasked` does: this
        runs mid-answer on the session the turn's lookups use, and an error
        that escaped would leave every later lookup failing.
        """
        try:
            async with self.session.begin_nested():
                memory = await self._write(fields, amount)
        except Exception:
            log.exception("ai: a memory could not be kept")
            return None
        await self.session.commit()
        await self.session.refresh(memory)
        return memory

    async def _write(self, fields: Mapping[str, Any], amount: Decimal | None) -> AIMemory:
        existing = next(
            (
                m
                for m in await self.listing()
                if m.kind == fields["kind"] and rules.same_thing(m.text, fields["text"])
            ),
            None,
        )
        if existing is not None:
            memory = existing
            memory.text = fields["text"]
            # Said again without a price or a reason, the old ones stand.
            memory.amount = amount if amount is not None else memory.amount
            memory.decision = fields["decision"] or memory.decision
            memory.note = fields["note"] or memory.note
            memory.url = fields["url"] or memory.url
            memory.user_id = self.user_id
            memory.updated_at = _now()
        else:
            memory = AIMemory(
                budget_id=self.budget_id,
                kind=fields["kind"],
                text=fields["text"],
                amount=amount,
                decision=fields["decision"],
                note=fields["note"],
                url=fields["url"],
                user_id=self.user_id,
                created_at=_now(),
                updated_at=_now(),
            )
            self.session.add(memory)
        await self.session.flush()
        await self._trim()
        return memory

    async def _trim(self) -> None:
        """Past the limit, the least recently touched give way."""
        over = await self.count() - rules.LIMIT
        if over <= 0:
            return
        oldest = (
            select(AIMemory.id)
            .where(AIMemory.budget_id == self.budget_id)
            .order_by(AIMemory.updated_at, AIMemory.id)
            .limit(over)
        )
        await self.session.execute(delete(AIMemory).where(AIMemory.id.in_(oldest)))

    async def get(self, memory_id: uuid.UUID) -> AIMemory | None:
        """Scoped by budget: an id alone must not reach across."""
        result = await self.session.execute(
            select(AIMemory).where(AIMemory.id == memory_id, AIMemory.budget_id == self.budget_id)
        )
        return result.scalar_one_or_none()

    async def forget(self, memory: AIMemory) -> None:
        await self.session.delete(memory)

    async def forget_all(self) -> None:
        await self.session.execute(delete(AIMemory).where(AIMemory.budget_id == self.budget_id))

    async def for_messages(self, message_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[AIMemory]]:
        """What was kept during each of these answers, and is still kept."""
        if not message_ids:
            return {}
        rows = await self.session.execute(
            select(AIMemory)
            .where(AIMemory.message_id.in_(message_ids), AIMemory.budget_id == self.budget_id)
            .order_by(AIMemory.created_at, AIMemory.id)
        )
        by_message: dict[uuid.UUID, list[AIMemory]] = {}
        for memory in rows.scalars().all():
            if memory.message_id is not None:
                by_message.setdefault(memory.message_id, []).append(memory)
        return by_message


def _now() -> datetime:
    """The moment a memory is touched, from this process's clock.

    Not the column's default, which is the transaction's start time: "most
    recently touched" decides what the prompt shows and what the limit
    removes, and two memories kept in one transaction would tie — leaving
    which of them gave way to chance.
    """
    return datetime.now(UTC)


def _escape(text: str) -> str:
    """A search term with LIKE's own wildcards made literal."""
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def attach_memories(
    session: AsyncSession, memory_ids: list[uuid.UUID], message_id: uuid.UUID
) -> None:
    """Say which answer these were kept during. They are kept before that
    answer has an id, like a proposal is."""
    if not memory_ids:
        return
    rows = await session.execute(select(AIMemory).where(AIMemory.id.in_(memory_ids)))
    for memory in rows.scalars().all():
        memory.message_id = message_id
