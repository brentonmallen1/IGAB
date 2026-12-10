"""Reads what `domain.tracking_start` works on: the stated values behind net
worth, the rows through which accounts arrived, and when each balance last
moved.

One reader per fact, shared by every balance chart — Net Worth, Account
Composition, the Overview card, Liabilities and Savings — so a marker on one
cannot name a different arrival from the same month on another.
"""

import uuid
from collections.abc import Sequence
from datetime import date
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import (
    Account,
    Asset,
    AssetValuation,
    AssetValueSnapshot,
    Liability,
    LiabilityBalanceSnapshot,
    PropertyProfile,
    PropertyValuationSettings,
    Transaction,
)
from igab.domain.activity_class import (
    ACTIVITY_REASON,
    OPENING_BALANCE_ROW,
    ActivityReason,
    apply_class_joins,
)
from igab.domain.tracking_start import Entry, StatedValue, place_entries
from igab.domain.valuations import (
    ESTIMATE_SOURCE,
    CountedSeries,
    RegisterPoint,
    ValuePoint,
    blend_method,
    counted_series,
)
from igab.integrations.realtyapi.parsers import price_paid, stored_details
from igab.repositories.txn_filters import BALANCE_ROW, LEAF, LIVE_ACCOUNT, NOT_DELETED, POSTED

ZERO = Decimal("0")


async def stated_values(session: AsyncSession, budget_id: uuid.UUID) -> list[StatedValue]:
    """Every live asset value and every debt with no account, with its dated
    series.

    Managed debts are counted through their linked account and must not
    appear here — that would count them twice. Unmanaged ones have no
    account, and without this they would vanish from net worth.

    An asset with a purchase date and an estimate history (a tracked house)
    counts that history from the purchase date up to its first check
    (`counted_series`, via `counted_by_asset`). Served, never stored: the
    register stays what was checked or typed, and switching median to mean
    moves the history with it.
    """
    assets = (
        await session.execute(
            select(Asset.id, Asset.name, Asset.manual_value, Asset.acquired_on).where(
                Asset.budget_id == budget_id,
                Asset.is_deleted == False,  # noqa: E712
            )
        )
    ).all()
    debts = (
        await session.execute(
            select(Liability.id, Liability.name, Liability.manual_balance).where(
                Liability.budget_id == budget_id,
                Liability.is_deleted == False,  # noqa: E712
                Liability.linked_account_id.is_(None),
            )
        )
    ).all()
    asset_points: dict[uuid.UUID, list[tuple[date, Decimal]]] = {a.id: [] for a in assets}
    debt_points: dict[uuid.UUID, list[tuple[date, Decimal]]] = {d.id: [] for d in debts}
    if asset_points:
        for asset_id, day, value in (
            await session.execute(
                select(
                    AssetValueSnapshot.asset_id, AssetValueSnapshot.date, AssetValueSnapshot.value
                )
                .where(AssetValueSnapshot.asset_id.in_(asset_points))
                .order_by(AssetValueSnapshot.date)
            )
        ).all():
            asset_points[asset_id].append((day, value))
    if debt_points:
        for liability_id, day, balance in (
            await session.execute(
                select(
                    LiabilityBalanceSnapshot.liability_id,
                    LiabilityBalanceSnapshot.date,
                    LiabilityBalanceSnapshot.balance,
                )
                .where(LiabilityBalanceSnapshot.liability_id.in_(debt_points))
                .order_by(LiabilityBalanceSnapshot.date)
            )
        ).all():
            debt_points[liability_id].append((day, balance))
    bought = {a.id: a.acquired_on for a in assets if a.acquired_on is not None}
    for asset_id, counted in (await counted_by_asset(session, budget_id, bought)).items():
        asset_points[asset_id] = [(p.date, p.value) for p in counted.points]
    return [
        *(
            StatedValue(
                kind="stated_asset",
                id=str(a.id),
                name=a.name,
                current=max(ZERO, a.manual_value or ZERO),
                points=tuple(asset_points[a.id]),
            )
            for a in assets
        ),
        *(
            StatedValue(
                kind="manual_debt",
                id=str(d.id),
                name=d.name,
                current=max(ZERO, d.manual_balance or ZERO),
                points=tuple(debt_points[d.id]),
            )
            for d in debts
        ),
    ]


async def counted_by_asset(
    session: AsyncSession, budget_id: uuid.UUID, bought: dict[uuid.UUID, date]
) -> dict[uuid.UUID, CountedSeries]:
    """What net worth reads for each bought asset that has an estimate
    history (`domain.valuations.counted_series`). Assets with none are left
    out: their register is all there is."""
    if not bought:
        return {}
    estimates: dict[uuid.UUID, dict[str, list[ValuePoint]]] = {}
    for asset_id, estimator, day, value in (
        await session.execute(
            select(
                AssetValuation.asset_id,
                AssetValuation.estimator,
                AssetValuation.date,
                AssetValuation.value,
            )
            .where(AssetValuation.asset_id.in_(bought), AssetValuation.kind == "value")
            .order_by(AssetValuation.date)
        )
    ).all():
        estimates.setdefault(asset_id, {}).setdefault(estimator, []).append(ValuePoint(day, value))
    if not estimates:
        return {}
    register: dict[uuid.UUID, list[RegisterPoint]] = {a: [] for a in estimates}
    for asset_id, day, value, source in (
        await session.execute(
            select(
                AssetValueSnapshot.asset_id,
                AssetValueSnapshot.date,
                AssetValueSnapshot.value,
                AssetValueSnapshot.source,
            )
            .where(AssetValueSnapshot.asset_id.in_(estimates))
            .order_by(AssetValueSnapshot.date)
        )
    ).all():
        register[asset_id].append(RegisterPoint(day, value, source == ESTIMATE_SOURCE))
    pages = {
        asset_id: details
        for asset_id, details in (
            await session.execute(
                select(PropertyProfile.asset_id, PropertyProfile.details).where(
                    PropertyProfile.asset_id.in_(estimates)
                )
            )
        ).all()
    }
    method = blend_method(
        await session.scalar(
            select(PropertyValuationSettings.blend).where(
                PropertyValuationSettings.budget_id == budget_id
            )
        )
    )
    out: dict[uuid.UUID, CountedSeries] = {}
    for asset_id, by_estimator in estimates.items():
        details = stored_details(pages.get(asset_id))
        out[asset_id] = counted_series(
            register[asset_id],
            by_estimator,
            method=method,
            bought_on=bought[asset_id],
            paid=price_paid(details, bought[asset_id]),
        )
    return out


async def opening_entries(
    session: AsyncSession, budget_id: uuid.UUID, since: date, through: date
) -> list[Entry]:
    """Accounts arriving in the register between `since` and `through`: the
    net of their opening rows (`OPENING_BALANCE_ROW`) per account per day and
    reason — a Starting Balance is the account arriving (`account`), history
    from before its budget start the rest of its position (`pre_start`).

    Leaves, because a class is a leaf's: a pre-start split whose legs someone
    filed counts as its legs say, not as the unfiled parent. They sum to the
    parent the balance reads, so the two stay reconcilable. Every live
    account, closed ones included, as the balance sheet counts them.
    """
    rows = (
        await session.execute(
            apply_class_joins(
                select(
                    Transaction.account_id,
                    Account.name,
                    Transaction.date,
                    ACTIVITY_REASON.label("reason"),
                    func.sum(Transaction.amount).label("amount"),
                )
                .join(Account, Account.id == Transaction.account_id)
                .where(
                    Account.budget_id == budget_id,
                    LIVE_ACCOUNT,
                    NOT_DELETED,
                    POSTED,
                    LEAF,
                    OPENING_BALANCE_ROW,
                    Transaction.date >= since,
                    Transaction.date <= through,
                )
                .group_by(Transaction.account_id, Account.name, Transaction.date, ACTIVITY_REASON)
            )
        )
    ).all()
    return [
        Entry(
            kind="pre_start" if r.reason == ActivityReason.BEFORE_BUDGET_START else "account",
            id=str(r.account_id),
            name=r.name,
            day=r.date,
            amount=r.amount,
        )
        for r in rows
    ]


async def entries_by_point(
    session: AsyncSession,
    budget_id: uuid.UUID,
    cutoffs: Sequence[date],
    since: date,
    today: date,
    stated: Sequence[StatedValue],
) -> list[list[Entry]]:
    """What entered the total in each point's stretch (`place_entries`):
    accounts through their opening rows, and each stated value at its first
    point. `stated` is the caller's, read once beside the balances it
    totals."""
    if not cutoffs:
        return []
    entries = await opening_entries(session, budget_id, since, cutoffs[-1])
    entries += [e for s in stated if (e := s.entry(today)) is not None]
    return place_entries(entries, cutoffs, since)


async def last_moved(
    session: AsyncSession, account_ids: Sequence[uuid.UUID], through: date
) -> dict[uuid.UUID, date]:
    """Each account's newest balance row on or before `through`. An account
    with none is absent: it has no balance to call stale."""
    if not account_ids:
        return {}
    rows = await session.execute(
        select(Transaction.account_id, func.max(Transaction.date))
        .where(
            Transaction.account_id.in_(account_ids),
            BALANCE_ROW,
            Transaction.amount != 0,
            Transaction.date <= through,
        )
        .group_by(Transaction.account_id)
    )
    return {account_id: day for account_id, day in rows.all()}
