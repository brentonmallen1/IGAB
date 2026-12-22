import uuid
from collections.abc import Iterable, Sequence
from datetime import date

from sqlalchemy import select

from igab.db.models import BudgetMove
from igab.repositories.base import BaseRepository
from igab.repositories.category_filters import tagged_category_ids


class BudgetMoveRepository(BaseRepository[BudgetMove]):
    model = BudgetMove

    def add_many(self, moves: Iterable[BudgetMove]) -> list[BudgetMove]:
        """Stage several audit rows for the next flush — a bulk assign writes
        one per envelope, and a flush apiece was most of what it cost."""
        staged = list(moves)
        self.session.add_all(staged)
        return staged

    async def get_for_month(self, budget_id: uuid.UUID, month: date) -> list[BudgetMove]:
        result = await self.session.execute(
            select(BudgetMove)
            .where(BudgetMove.budget_id == budget_id, BudgetMove.month == month)
            .order_by(BudgetMove.created_at.desc())
        )
        return list(result.scalars().all())

    async def outflows_from(
        self,
        budget_id: uuid.UUID,
        system_keys: Sequence[str],
        start_month: date,
        end_month: date,
    ) -> list[BudgetMove]:
        """Money moved OUT of envelopes tagged any of these, by budget month,
        newest first.

        The audit trail as a fact: to another envelope or back to Ready to
        Assign (`to_category_id` NULL). Read by the Savings report's drains.

        A since-deleted envelope's moves are included: the move happened while
        it was tagged. So this reads `tagged_category_ids`, the row question,
        as `txn_filters.category_tagged` does for transactions — not
        `carries_system_tag`, which asks which categories count as tagged now.
        """
        result = await self.session.execute(
            select(BudgetMove)
            .where(
                BudgetMove.budget_id == budget_id,
                BudgetMove.from_category_id.in_(tagged_category_ids(*system_keys)),
                BudgetMove.month >= start_month,
                BudgetMove.month <= end_month,
            )
            .order_by(BudgetMove.created_at.desc())
        )
        return list(result.scalars().all())
