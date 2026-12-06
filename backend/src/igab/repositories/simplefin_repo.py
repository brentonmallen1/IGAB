import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import SimpleFINConnection


class SimpleFINRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get(self, connection_id: uuid.UUID) -> SimpleFINConnection | None:
        result = await self.session.execute(
            select(SimpleFINConnection).where(SimpleFINConnection.id == connection_id)
        )
        return result.scalar_one_or_none()

    async def get_all_for_budget(self, budget_id: uuid.UUID) -> list[SimpleFINConnection]:
        result = await self.session.execute(
            select(SimpleFINConnection)
            .where(SimpleFINConnection.budget_id == budget_id)
            .order_by(SimpleFINConnection.created_at, SimpleFINConnection.id)
        )
        return list(result.scalars().all())

    async def sharing_quota(self, conn: SimpleFINConnection) -> list[SimpleFINConnection]:
        """Every row holding the same access URL as ``conn``, itself included,
        oldest first.

        The bridge counts requests per access URL, not per row here. One URL
        can sit behind several rows — the migration that gave connections a
        budget cloned a connection once for each budget it had been serving —
        and those rows spend one daily allowance between them. The ciphertext
        is the identity: a clone is a verbatim copy, and two separate setups
        never encrypt to the same text.
        """
        result = await self.session.execute(
            select(SimpleFINConnection)
            .where(SimpleFINConnection.access_url_encrypted == conn.access_url_encrypted)
            .order_by(SimpleFINConnection.created_at, SimpleFINConnection.id)
        )
        return list(result.scalars().all())

    async def update_all(self, connection_ids: list[uuid.UUID], **kwargs: Any) -> None:
        """One write to several rows — the request counters a quota's sharers
        hold in common."""
        await self.session.execute(
            update(SimpleFINConnection)
            .where(SimpleFINConnection.id.in_(connection_ids))
            .values(**kwargs, updated_at=func.now())
        )
        await self.session.flush()

    async def create(self, **kwargs: Any) -> SimpleFINConnection:
        obj = SimpleFINConnection(**kwargs)
        self.session.add(obj)
        await self.session.flush()
        await self.session.refresh(obj)
        return obj

    async def update(self, connection_id: uuid.UUID, **kwargs: Any) -> SimpleFINConnection:
        kwargs["updated_at"] = func.now()
        await self.session.execute(
            update(SimpleFINConnection)
            .where(SimpleFINConnection.id == connection_id)
            .values(**kwargs)
        )
        await self.session.flush()
        result = await self.session.execute(
            select(SimpleFINConnection).where(SimpleFINConnection.id == connection_id)
        )
        return result.scalar_one()

    async def delete(self, connection_id: uuid.UUID) -> None:
        from sqlalchemy import delete

        await self.session.execute(
            delete(SimpleFINConnection).where(SimpleFINConnection.id == connection_id)
        )
        await self.session.flush()
