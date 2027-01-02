"""Bulk assign strategies behind the TBA hero's Assign dropdown.

Each strategy computes, per eligible category, a target assigned value for
the month; the delta between current and target is what moves. Previews,
menu totals, and apply all run through the same builder so the number shown
in the dropdown row, the modal table, and the applied result can never
diverge. Apply recomputes server-side (the request carries no amounts) and
routes every nonzero delta through BudgetService.move_money_many — one move
per envelope — so each change lands in the budget_moves audit trail.

Eligibility: non-system, non-hidden categories. Hidden categories are
archived — silently re-funding them via "Assigned Last Month" would move
money into invisible envelopes. (Cover-overspent deliberately still includes
hidden categories; overspending participates in TBA regardless.)
"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Any

from igab.db.models import Category, CategoryTarget
from igab.domain.money import quantize_cents
from igab.repositories.category_repo import CategoryGroupRepository, CategoryRepository
from igab.repositories.target_repo import TargetRepository
from igab.services.budget_service import (
    BudgetService,
    BudgetSummary,
    CategoryBalance,
    CategoryHistory,
    MoneyMove,
    first_of_month,
)
from igab.services.target_service import TargetService

HISTORY_STRATEGIES = (
    "last_month_assigned",
    "last_month_spent",
    "average_assigned",
    "average_spent",
)
ASSIGN_STRATEGIES = (
    "underfunded",
    "target_amount",
    *HISTORY_STRATEGIES,
    "reduce_overfunded",
    "reset_available",
    "reset_assigned",
)

ZERO = Decimal("0")


def history_assigned(history: CategoryHistory, name: str, limit: Decimal | None) -> Decimal:
    """What a history figure sets ASSIGNED to: the figure, but never past
    what the envelope's stop leaves room for (`TargetService.assign_limit`).
    The dropdown's strategies and the inspector's buttons both set this; the
    client draws the same from the served `assign_limit`."""
    figure = history.figure(name)
    return figure if limit is None else min(figure, limit)


def strategy_new_assigned(
    strategy: str,
    current_assigned: Decimal,
    available: Decimal,
    history: CategoryHistory | None,
    returnable: Decimal | None = None,
    limit: Decimal | None = None,
) -> Decimal | None:
    """Target assigned value for one category under a bulk strategy.

    None means the category is untouched by this strategy. History
    strategies SET assigned to the historical value (matching the existing
    per-category auto-assign semantics) — setting below current returns
    money to TBA. `limit` is the stop's bound on them (`history_assigned`).

    `returnable` is `TargetService.returnable` — what Reduce Overfunded may
    hand back — or None for a category without a target. The amount is the
    target service's to decide, not this function's: it pulled back to a
    duty passed in from there, and a target with a stop needs a second
    bound (never below the stop) that only the target row knows.
    """
    if strategy in HISTORY_STRATEGIES:
        assert history is not None, "a history strategy needs the category's history"
        return history_assigned(history, strategy, limit)
    if strategy == "reduce_overfunded":
        # Mirror of "underfunded": categories assigned beyond their target come
        # back down to it and the excess returns to TBA.
        #
        # **Bounded by what is still in the envelope** (`returnable`). Money
        # assigned above a target has often been spent, and spent money cannot
        # return to Ready to Assign. Unbounded, this took a category with
        # target 100, assigned 150 and 400 spent — available −250 — down to
        # 100 assigned and −300 available: it manufactured 50 of overspending
        # and told the user it was returning 50 of surplus.
        #
        # A category over its target with nothing left in it is
        # over-*assigned*, not over-funded: there is nothing to pull back, and
        # `TargetService.calculate_status` reads it "spent_past_target" from
        # this same `returnable`, so the overfunded filter no longer lists a
        # row this strategy skips. One narrower case remains, on purpose: an
        # envelope carried in above its stop is overfunded, but none of that
        # is this month's to return. Pinned by
        # `test_reduce_overfunded_never_pulls_back_spent_money`.
        if returnable is None or returnable <= ZERO:
            return None
        return current_assigned - returnable
    if strategy == "reset_available":
        # Only positive available returns to TBA; overspent categories are
        # Cover Overspending's job. Assigned may legitimately go negative.
        if available > ZERO:
            return current_assigned - available
        return None
    if strategy == "reset_assigned":
        return ZERO if current_assigned != ZERO else None
    raise ValueError(f"Unknown assign strategy: {strategy}")


def pick_target_figure(
    target_assigned: Decimal, cover_target_assigned: Decimal | None, covered: bool
) -> Decimal:
    """Target Amount's figure for one envelope: "Cover + target" when it was
    chosen (`covered`) and is offered, else the target amount. Where it is not
    offered (None) the envelope takes its target amount whatever was chosen.

    The client makes the same pick from the two served figures before the
    round-trip (frontend utils/targetCover.ts `pickTargetFigure`); both suites
    run `shared/target_cover_cases.json`."""
    if covered and cover_target_assigned is not None:
        return cover_target_assigned
    return target_assigned


def distribute_fill(
    shortfalls: dict[uuid.UUID, Decimal],
    available_tba: Decimal,
) -> dict[uuid.UUID, Decimal]:
    """Fill-targets distribution: proportional within TBA, capped per need.

    Byte-identical to the original fill-targets endpoint math (half-even
    cent rounding) so underfunded previews keep their historical behavior.
    """
    available_tba = max(ZERO, available_tba)
    total_shortfall = sum(shortfalls.values(), ZERO)
    result: dict[uuid.UUID, Decimal] = {}
    for cat_id, needed in shortfalls.items():
        if total_shortfall > ZERO:
            proportion = needed / total_shortfall
            proposed = min(needed, quantize_cents(proportion * available_tba))
        else:
            proposed = ZERO
        result[cat_id] = proposed
    return result


@dataclass
class AssignPreviewItem:
    category_id: uuid.UUID
    category_name: str
    current_assigned: Decimal
    new_assigned: Decimal
    delta: Decimal
    #: `target_amount` only: the row's figure under each choice — Target, and
    #: "Cover + target" — on a row offered that choice. Both None on every
    #: other row and for every other strategy. `new_assigned` is the one
    #: the request's `cover_ids` picked.
    target_assigned: Decimal | None = None
    cover_target_assigned: Decimal | None = None


@dataclass
class AssignPreview:
    strategy: str
    items: list[AssignPreviewItem]
    total_amount: Decimal
    total_needed: Decimal | None  # underfunded only: unclamped total need
    to_assign: Decimal
    to_return: Decimal
    tba_before: Decimal
    tba_after: Decimal
    affected_count: int
    #: Categories this strategy would leave newly in the red, and by how much
    #: in total. Two strategies legitimately do this — the history ones SET
    #: assigned to a past figure, and Reset Assigned zeroes it — so money
    #: already spent from the envelope stops being funded. That is what the
    #: user asked for; a preview that does not say so is the surprise.
    #:
    #: "Newly": a category already overspent before the strategy runs is not
    #: counted, or every preview in an overspent month would carry a warning
    #: about a state it did not create.
    newly_overspent_count: int = 0
    newly_overspent_total: Decimal = ZERO
    # Set by apply(): the change-log batch the moves were recorded under, so
    # the caller can offer an undo of the whole strategy.
    batch_id: uuid.UUID | None = None


@dataclass
class AssignTotals:
    month: date
    tba: Decimal
    #: The same pair `BudgetSummary` serves, in the same words: the whole red,
    #: and how much of it rode onto a card. The dropdown's Cover row and the
    #: hero chip read one client-side implementation over this shape
    #: (frontend `budgetTotals.overspending`), which is what stops the two
    #: from drifting again — they carried `total_overspent_cash` and
    #: `total_overspent` respectively, and disagreed for a release.
    total_overspent: Decimal
    total_overspent_credit: Decimal
    strategies: list[AssignPreview]


@dataclass
class _AssignContext:
    month: date
    summary: BudgetSummary
    balances: dict[uuid.UUID, CategoryBalance]
    eligible: list[Category]
    #: Empty unless the strategy reads history (`HISTORY_STRATEGIES`): the
    #: other six never look, and loading it was most of what they cost.
    histories: dict[uuid.UUID, CategoryHistory]
    targets: dict[uuid.UUID, CategoryTarget]


class AssignService:
    def __init__(
        self,
        budget_service: BudgetService,
        target_repo: TargetRepository,
        target_service: TargetService,
        category_repo: CategoryRepository,
        category_group_repo: CategoryGroupRepository,
    ) -> None:
        self.budget_service = budget_service
        self.target_repo = target_repo
        self.target_service = target_service
        self.category_repo = category_repo
        self.category_group_repo = category_group_repo

    async def _gather(
        self, budget_id: uuid.UUID, month: date, *, with_histories: bool
    ) -> _AssignContext:
        month_start = first_of_month(month)
        summary = await self.budget_service.get_budget_summary(budget_id, month_start)
        balances = {b.category_id: b for b in summary.category_balances}

        # `is_fundable` (IS_FUNDABLE, category_filters.py) — where money may
        # ENTER, which is this endpoint's question. It used to read
        # `is_assignable`, which answers what a *picker* may offer, and the two
        # are not the same envelope set: a card's envelope lives in a
        # hidden group, so it failed `is_assignable` and a paydown target set
        # on a card silently never filled. The comment defending the old
        # conflation claimed excluding card envelopes "would" break exactly
        # that; measuring showed it already had.
        #
        # `include_archived=False` still: it filters the category's own flag,
        # and a card's envelope own flag is false — only its group is hidden.
        # An archived envelope is not a target this should fill.
        categories = await self.category_repo.get_all(budget_id, include_archived=False)
        eligible = [c for c in categories if c.is_fundable]

        histories = (
            await self.budget_service.get_category_histories(
                budget_id, [c.id for c in eligible], month_start
            )
            if with_histories
            else {}
        )
        return _AssignContext(
            month=month_start,
            summary=summary,
            balances=balances,
            eligible=eligible,
            histories=histories,
            targets=await self._targets([c.id for c in eligible]),
        )

    async def _targets(self, category_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, CategoryTarget]:
        targets = await self.target_repo.get_by_category_ids(list(category_ids))
        return {t.category_id: t for t in targets}

    @staticmethod
    def _figures(ctx: _AssignContext, category_id: uuid.UUID) -> dict[str, Any]:
        """The month's served figures for one category, as the target
        arithmetic takes them — zero for a category the summary lacks."""
        bal = ctx.balances.get(category_id)
        return dict(
            assigned=bal.assigned if bal else ZERO,
            activity=bal.activity if bal else ZERO,
            available=bal.available if bal else ZERO,
            month=ctx.month,
        )

    def _returnable(self, ctx: _AssignContext, category_id: uuid.UUID) -> Decimal | None:
        """What Reduce Overfunded may return from a category, or None
        without a target (`TargetService.returnable`)."""
        target = ctx.targets.get(category_id)
        if target is None:
            return None
        return self.target_service.returnable(target, **self._figures(ctx, category_id))

    def _assign_limit(self, ctx: _AssignContext, category_id: uuid.UUID) -> Decimal | None:
        """The stop's bound on a history figure, or None without a stop
        (`TargetService.assign_limit`)."""
        target = ctx.targets.get(category_id)
        if target is None:
            return None
        bal = ctx.balances.get(category_id)
        return self.target_service.assign_limit(
            target,
            assigned=bal.assigned if bal else ZERO,
            available=bal.available if bal else ZERO,
        )

    def _target_choice(
        self, ctx: _AssignContext, category_id: uuid.UUID
    ) -> tuple[Decimal, Decimal | None] | None:
        """A targeted category's two figures — Target
        (`TargetService.target_assigned`) and "Cover + target"
        (`TargetService.cover_and_target_assigned`, None where not offered)
        — or None without a target."""
        target = ctx.targets.get(category_id)
        if target is None:
            return None
        figures = self._figures(ctx, category_id)
        return (
            self.target_service.target_assigned(target, **figures),
            self.target_service.cover_and_target_assigned(target, **figures),
        )

    def _target_assigned(
        self,
        ctx: _AssignContext,
        category_id: uuid.UUID,
        cover_ids: Collection[uuid.UUID] = (),
    ) -> Decimal | None:
        """What "target amounts" sets a category's assigned to, or None
        without a target. A category in `cover_ids` takes "Cover + target"
        where that is offered; every other takes its target amount. The one
        place either is chosen — the inspector's buttons, its several-selected
        dialog and the dropdown's preview and apply all come through here."""
        choice = self._target_choice(ctx, category_id)
        if choice is None:
            return None
        return pick_target_figure(*choice, category_id in cover_ids)

    def _offered_cover_ids(self, ctx: _AssignContext) -> frozenset[uuid.UUID]:
        """Every eligible envelope "Cover + target" is offered on."""
        return frozenset(
            cat.id
            for cat in ctx.eligible
            if (choice := self._target_choice(ctx, cat.id)) is not None and choice[1] is not None
        )

    async def set_to_targets(
        self,
        budget_id: uuid.UUID,
        month: date,
        category_ids: list[uuid.UUID],
        cover_ids: Collection[uuid.UUID] = (),
    ) -> None:
        """The inspector's per-category "Target amount": the dropdown's
        `target_amount` strategy, for the selected categories only. A
        category without a target is left alone; one in `cover_ids` takes
        "Cover + target" where that is offered."""
        ctx = await self._gather(budget_id, month, with_histories=False)
        wanted = set(category_ids)
        covered = set(cover_ids)
        amounts: dict[uuid.UUID, Decimal] = {}
        for cat in ctx.eligible:
            if cat.id not in wanted:
                continue
            new = self._target_assigned(ctx, cat.id, covered)
            bal = ctx.balances.get(cat.id)
            if new is not None and new != (bal.assigned if bal else ZERO):
                amounts[cat.id] = new
        await self.budget_service.set_assignments(budget_id, ctx.month, amounts)

    async def set_to_history(
        self, budget_id: uuid.UUID, month: date, category_ids: Sequence[uuid.UUID], name: str
    ) -> None:
        """The inspector's history buttons: set each envelope to its own
        figure of that name, as one write."""
        ctx = await self._gather(budget_id, month, with_histories=False)
        # `_gather` loads the eligible envelopes' targets. An archived one can
        # be asked about too, and the client is served its stop
        # (`assign_limit`), so the write has to honor it.
        ctx.targets = await self._targets(category_ids)
        histories = await self.budget_service.get_category_histories(
            budget_id, category_ids, ctx.month
        )
        amounts = {
            cid: history_assigned(histories[cid], name, self._assign_limit(ctx, cid))
            for cid in category_ids
        }
        await self.budget_service.set_assignments(budget_id, ctx.month, amounts)

    def _underfunded_items(self, ctx: _AssignContext) -> tuple[list[AssignPreviewItem], Decimal]:
        """Fill-to-target, pro-rated within TBA; and the unclamped need."""
        shortfalls: dict[uuid.UUID, Decimal] = {}
        for cat in ctx.eligible:
            target = ctx.targets.get(cat.id)
            bal = ctx.balances.get(cat.id)
            if target is None or bal is None:
                continue
            needed = self.target_service.calculate_needed(
                target, bal.assigned, bal.available, activity=bal.activity, month=ctx.month
            )
            if needed > ZERO:
                shortfalls[cat.id] = needed
        proposed = distribute_fill(shortfalls, ctx.summary.to_be_assigned)
        name_map = {c.id: c.name for c in ctx.eligible}
        items = []
        for cat_id in shortfalls:
            bal = ctx.balances[cat_id]
            delta = proposed[cat_id]
            # Zero-delta rows stay visible in the preview: they show what
            # a too-small TBA couldn't reach.
            items.append(
                AssignPreviewItem(
                    category_id=cat_id,
                    category_name=name_map[cat_id],
                    current_assigned=bal.assigned,
                    new_assigned=bal.assigned + delta,
                    delta=delta,
                )
            )
        return items, sum(shortfalls.values(), ZERO)

    def _new_assigned(
        self,
        ctx: _AssignContext,
        strategy: str,
        cat: Category,
        current: Decimal,
        available: Decimal,
    ) -> Decimal | None:
        """A history or reset strategy's figure for one category; None leaves
        it alone. Target amounts are `_set_items`' own branch."""
        return strategy_new_assigned(
            strategy,
            current,
            available,
            ctx.histories.get(cat.id),
            self._returnable(ctx, cat.id),
            self._assign_limit(ctx, cat.id),
        )

    def _set_items(
        self, ctx: _AssignContext, strategy: str, cover_ids: Collection[uuid.UUID]
    ) -> list[AssignPreviewItem]:
        items = []
        for cat in ctx.eligible:
            bal = ctx.balances.get(cat.id)
            current = bal.assigned if bal else ZERO
            available = bal.available if bal else ZERO
            plain: Decimal | None = None
            cover: Decimal | None = None
            if strategy == "target_amount":
                # Every targeted envelope reads what its target asks this
                # month, over-assigned ones included. Not pro-rated — unlike
                # Underfunded it may assign past TBA, and the preview's
                # TBA-after says so.
                choice = self._target_choice(ctx, cat.id)
                if choice is None:
                    continue
                plain, cover = choice
                new: Decimal | None = pick_target_figure(plain, cover, cat.id in cover_ids)
            else:
                new = self._new_assigned(ctx, strategy, cat, current, available)
            # A row offered "Cover + target" stays listed even when its chosen
            # figure moves nothing: an envelope that spent what it was given
            # reads its target as met (case E), and the choice is the only
            # way to reach it from here.
            if new is None or (new == current and cover is None):
                continue
            items.append(
                AssignPreviewItem(
                    category_id=cat.id,
                    category_name=cat.name,
                    current_assigned=current,
                    new_assigned=new,
                    delta=new - current,
                    target_assigned=plain if cover is not None else None,
                    cover_target_assigned=cover,
                )
            )
        return items

    def _headline(
        self,
        ctx: _AssignContext,
        strategy: str,
        to_assign: Decimal,
        to_return: Decimal,
        cover_ids: Collection[uuid.UUID],
    ) -> Decimal:
        """The figure the dropdown row shows for a strategy."""
        if strategy == "underfunded":
            return to_assign
        if strategy == "target_amount" or strategy in HISTORY_STRATEGIES:
            # The YNAB-style headline: the total the strategy would leave
            # assigned across the categories it governs, unchanged ones
            # included — every eligible one for history, the targeted ones
            # for target amounts.
            total = ZERO
            for cat in ctx.eligible:
                bal = ctx.balances.get(cat.id)
                current = bal.assigned if bal else ZERO
                available = bal.available if bal else ZERO
                if strategy == "target_amount":
                    new = self._target_assigned(ctx, cat.id, cover_ids)
                    if new is None:
                        continue
                else:
                    new = self._new_assigned(ctx, strategy, cat, current, available)
                total += new if new is not None else current
            return total
        # Resets: net amount returned to TBA.
        return to_return - to_assign

    def _build_preview(
        self, ctx: _AssignContext, strategy: str, cover_ids: Collection[uuid.UUID] = ()
    ) -> AssignPreview:
        if strategy not in ASSIGN_STRATEGIES:
            raise ValueError(f"Unknown assign strategy: {strategy}")
        total_needed: Decimal | None = None
        if strategy == "underfunded":
            items, total_needed = self._underfunded_items(ctx)
        else:
            items = self._set_items(ctx, strategy, cover_ids)

        items.sort(key=lambda i: (-abs(i.delta), i.category_name))
        to_assign = sum((i.delta for i in items if i.delta > ZERO), ZERO)
        to_return = sum((-i.delta for i in items if i.delta < ZERO), ZERO)
        affected_count = sum(1 for i in items if i.delta != ZERO)
        total_amount = self._headline(ctx, strategy, to_assign, to_return, cover_ids)

        # What each touched envelope would hold afterwards. `available` moves
        # with `assigned` one for one, which is the same relation
        # `reset_available` inverts to empty an envelope exactly.
        newly_red: list[Decimal] = []
        for item in items:
            bal = ctx.balances.get(item.category_id)
            if bal is None or bal.available < ZERO:
                continue
            after = bal.available + item.delta
            if after < ZERO:
                newly_red.append(-after)

        tba_before = ctx.summary.to_be_assigned
        return AssignPreview(
            strategy=strategy,
            items=items,
            total_amount=total_amount,
            total_needed=total_needed,
            to_assign=to_assign,
            to_return=to_return,
            tba_before=tba_before,
            tba_after=tba_before - to_assign + to_return,
            affected_count=affected_count,
            newly_overspent_count=len(newly_red),
            newly_overspent_total=sum(newly_red, ZERO),
        )

    async def strategy_totals(
        self, budget_id: uuid.UUID, month: date, *, cover_all: bool = False
    ) -> AssignTotals:
        """Every strategy's menu row. `cover_all`: Target Amount's row reads
        "Cover + target" wherever it is offered — the device setting that also
        defaults the preview to it — so the menu and the preview agree."""
        ctx = await self._gather(budget_id, month, with_histories=True)
        cover_ids = self._offered_cover_ids(ctx) if cover_all else frozenset()
        return AssignTotals(
            month=ctx.month,
            tba=ctx.summary.to_be_assigned,
            total_overspent=ctx.summary.total_overspent,
            total_overspent_credit=ctx.summary.total_overspent_credit,
            strategies=[self._build_preview(ctx, s, cover_ids) for s in ASSIGN_STRATEGIES],
        )

    async def preview(
        self,
        budget_id: uuid.UUID,
        month: date,
        strategy: str,
        cover_ids: Collection[uuid.UUID] = (),
        *,
        cover_all: bool = False,
    ) -> AssignPreview:
        """`cover_ids` (target amounts only): the categories that take
        "Cover + target" instead of their target amount. `cover_all` takes it
        wherever it is offered instead — the device setting's default, before
        the person has picked a row."""
        if strategy not in ASSIGN_STRATEGIES:
            raise ValueError(f"Unknown assign strategy: {strategy}")
        ctx = await self._gather(budget_id, month, with_histories=strategy in HISTORY_STRATEGIES)
        covered = self._offered_cover_ids(ctx) if cover_all else frozenset(cover_ids)
        return self._build_preview(ctx, strategy, covered)

    async def apply(
        self,
        budget_id: uuid.UUID,
        month: date,
        strategy: str,
        cover_ids: Collection[uuid.UUID] = (),
    ) -> AssignPreview:
        """Recompute the strategy fresh and apply it, one move per envelope,
        under one change-log batch — mixed `cover_ids` included."""
        preview = await self.preview(budget_id, month, strategy, cover_ids)
        moves = [
            MoneyMove(None, item.category_id, item.delta)
            if item.delta > ZERO
            else MoneyMove(item.category_id, None, -item.delta)
            for item in preview.items
            if item.delta != ZERO
        ]
        with self.budget_service.changes.batch() as batch_id:
            preview.batch_id = batch_id
            await self.budget_service.move_money_many(budget_id, month, moves)
        return preview
