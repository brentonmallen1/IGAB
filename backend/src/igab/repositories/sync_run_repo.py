"""Reading and writing the bank-sync log."""

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from igab.db.models import SimpleFINConnection, SyncRun, SyncRunAccount
from igab.domain.bank_absence import LOOKBACK_DAYS, Absence


class SyncRunRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def create(self, *, accounts: list[dict], **fields) -> SyncRun:
        run = SyncRun(**fields)
        self.session.add(run)
        await self.session.flush()
        for row in accounts:
            self.session.add(SyncRunAccount(sync_run_id=run.id, **row))
        await self.session.flush()
        return run

    async def list_runs(
        self,
        *,
        budget_id: uuid.UUID | None = None,
        connection_id: uuid.UUID | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[SyncRun], int]:
        filters = []
        if budget_id is not None:
            filters.append(SyncRun.budget_id == budget_id)
        if connection_id is not None:
            filters.append(SyncRun.connection_id == connection_id)

        total = await self.session.scalar(select(func.count()).select_from(SyncRun).where(*filters))
        result = await self.session.execute(
            select(SyncRun)
            .where(*filters)
            .order_by(SyncRun.seq.desc())
            .limit(limit)
            .offset(offset)
            # `SyncRun.attention` reads them: an account the feed sent
            # nothing for is one of the things a run can need attention for.
            .options(selectinload(SyncRun.accounts))
        )
        return list(result.scalars().all()), int(total or 0)

    async def get(self, run_id: uuid.UUID) -> SyncRun | None:
        result = await self.session.execute(
            select(SyncRun).where(SyncRun.id == run_id).options(selectinload(SyncRun.accounts))
        )
        return result.scalar_one_or_none()

    async def latest_per_connection(self, budget_id: uuid.UUID) -> list[SyncRun]:
        """Each connection's most recent run in this budget, whatever it
        said, with its per-account rows.

        The latest run rather than the latest run *with* a finding: the
        question the UI asks is "is anything broken right now", and a stale
        finding from three runs ago would answer it wrongly in both
        directions.

        Per connection, because a run is about one connection's accounts.
        The budget's single latest run answered for one bank and was read as
        answering for all of them: with two connected, whichever synced
        second decided whether the other's broken link was still badged.

        Only the budget's own connections. A connection used to be run
        against every budget its owner belonged to, so the log holds runs by
        connections that serve somewhere else — each one reporting this
        budget's accounts as broken links, and none of them ever to be
        followed by a run that says otherwise.
        """
        result = await self.session.execute(
            select(SyncRun)
            .join(SimpleFINConnection, SimpleFINConnection.id == SyncRun.connection_id)
            .where(SyncRun.budget_id == budget_id, SimpleFINConnection.budget_id == budget_id)
            .distinct(SyncRun.connection_id)
            .order_by(SyncRun.connection_id, SyncRun.seq.desc())
            .options(selectinload(SyncRun.accounts))
        )
        return sorted(result.scalars().all(), key=lambda run: run.seq)

    async def recent_absences(self, budget_id: uuid.UUID) -> list[Absence]:
        """Every row a recent run found missing from the feed, oldest first.

        Recent is `bank_absence.LOOKBACK_DAYS`. A run since undone is left
        out: its removals were taken back with it, so its entries describe
        nothing that is still true.
        """
        cutoff = datetime.now(UTC) - timedelta(days=LOOKBACK_DAYS)
        result = await self.session.execute(
            select(SyncRun.no_longer_reported)
            .where(
                SyncRun.budget_id == budget_id,
                SyncRun.created_at >= cutoff,
                SyncRun.undone_at.is_(None),
                func.jsonb_array_length(SyncRun.no_longer_reported) > 0,
            )
            .order_by(SyncRun.seq)
        )
        return [Absence.from_record(entry) for entries in result.scalars() for entry in entries]

    async def recorded_gaps_for(
        self, account_ids: Sequence[uuid.UUID], limit: int
    ) -> dict[uuid.UUID, list[Decimal | None]]:
        """Each account's bank − ledger gap as its last `limit` runs recorded
        it, newest first — the input `domain.bank_balance.drift_persists`
        judges. None where a run recorded either figure as unknown, so a run
        that could not measure breaks a streak rather than being skipped
        over. A run since undone is left out: its rows were taken back, so
        the ledger figure it recorded is no longer one the account had.

        One grouped statement for a whole listing, ordered by the run's
        `seq` (unique), so "the last six" is the same six on every read.
        """
        if not account_ids:
            return {}
        rank = (
            func.row_number()
            .over(partition_by=SyncRunAccount.account_id, order_by=SyncRun.seq.desc())
            .label("rank")
        )
        ranked = (
            select(
                SyncRunAccount.account_id,
                SyncRunAccount.bank_balance,
                SyncRunAccount.ledger_cleared_balance,
                rank,
            )
            .join(SyncRun, SyncRun.id == SyncRunAccount.sync_run_id)
            .where(SyncRunAccount.account_id.in_(account_ids), SyncRun.undone_at.is_(None))
            .subquery()
        )
        result = await self.session.execute(
            select(ranked.c.account_id, ranked.c.bank_balance, ranked.c.ledger_cleared_balance)
            .where(ranked.c.rank <= limit)
            .order_by(ranked.c.account_id, ranked.c.rank)
        )
        gaps: dict[uuid.UUID, list[Decimal | None]] = {i: [] for i in account_ids}
        for account_id, bank, ledger in result.all():
            gaps[account_id].append(None if bank is None or ledger is None else bank - ledger)
        return gaps

    async def mark_undone(self, run: SyncRun) -> None:
        run.undone_at = datetime.now(UTC)
        await self.session.flush()

    async def purge_older_than(self, days: int) -> int:
        """Drop runs past the retention window. Returns how many went."""
        cutoff = datetime.now(UTC) - timedelta(days=days)
        result = await self.session.execute(
            delete(SyncRun).where(SyncRun.created_at < cutoff).returning(SyncRun.id)
        )
        return len(list(result.scalars().all()))
