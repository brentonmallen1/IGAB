"""The Dispensable report — the wiring.

The rows are `TransactionRepository.dispensable_rows` (`DISPENSABLE_ROW`), read
once over the window and the equal-length window before it. What the tagged
envelopes were assigned, had left and went over by is Plan vs Spent's: the
plan ledger walked against the budget page's Available (`plan_vs_spent.walk`),
so neither this report nor that one can disagree with the page. The arithmetic
is `domain.dispensable`.

**Whole months.** The range is widened to the months it touches
(`dates.months_touched`): an assignment is a month's, so half a month's
spending cannot be held to it. It reads through the reader's today, and never
before the budget's first month. The dates served are the ones read.

**The running month's overspending counts here**, and Plan vs Spent leaves it
out. That report names habits, and a month still running is not one yet; this
one answers "are we within it", which an envelope already negative has
settled. The running month is marked partial, and `average_month` skips it.
"""

import uuid
from dataclasses import asdict
from datetime import date
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from igab.domain.dates import month_start, month_starts, months_touched, previous_window
from igab.domain.dispensable import (
    DispensableRow,
    Envelope,
    EnvelopeMonth,
    Window,
    average_month,
    category_lines,
    figures,
    month_lines,
    payee_lines,
    purchase_list,
    within,
)
from igab.domain.income_split import clamp_to_history
from igab.domain.tag_implication import DISPENSABLE_KEY, keys_counting_as
from igab.repositories.tag_repo import TagRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.plan_ledger import PlanCategory, plan_ledger
from igab.services.plan_vs_spent import walk
from igab.services.report_day import reader_today
from igab.services.report_service import ReportService

ZERO = Decimal("0")


def _previous(window: Window, earliest: date | None) -> Window | None:
    """The equal-length window before this one (`domain.dates.previous_window`),
    or None when there is none to read.

    None when any of it falls before the budget's first month: a stretch
    nobody recorded is not a stretch of zero spending, and setting this window
    against one would read every figure as a rise from nothing."""
    if window.days == 0 or earliest is None:
        return None
    start, end = previous_window(window.start, window.end)
    if start < month_start(earliest):
        return None
    return Window(start, end)


async def _envelope_months(
    session: AsyncSession,
    budget_id: uuid.UUID,
    envelopes: list[Envelope],
    months: list[date],
    end: date,
) -> list[EnvelopeMonth]:
    """Every tagged envelope's months. One with no row in the ledger is walked
    too: money it saved earlier is still left in it."""
    if not envelopes or not months:
        return []
    ids = [e.category_id for e in envelopes]
    ledger = await plan_ledger(session, budget_id, months[0], end, category_ids=ids)
    balances = await ReportService(session).envelope_balances(budget_id, ids, months)
    return [
        EnvelopeMonth(
            category_id=e.category_id,
            month=month,
            assigned=cell.assigned,
            left=outcome.left,
            over=outcome.overspent if outcome.over else ZERO,
            estimated=outcome.estimated,
        )
        for e in envelopes
        for month, (cell, outcome) in zip(
            months,
            walk(
                ledger.get(e.category_id)
                or PlanCategory(e.category_id, e.name, e.group_name, sinking_fund=False),
                months,
                balances.get(e.category_id),
            ),
            strict=True,
        )
    ]


async def dispensable(
    session: AsyncSession,
    budget_id: uuid.UUID,
    start: date,
    end: date,
    today: date | None = None,
) -> dict:
    """The report over the months [start, end] touches: what went to
    Dispensable envelopes, every purchase, payee, category and month of it,
    and whether it stayed within what the envelopes held."""
    today = reader_today(today)
    repo = TransactionRepository(session)
    earliest = await repo.earliest_date(budget_id)
    start, end = months_touched(start, end, today)
    # No transaction at all: the history is this month, not every month since
    # the picker's earliest date.
    start, clamped = clamp_to_history(start, earliest or end)
    current = Window(start, end)
    previous = _previous(current, earliest)
    months = month_starts(start, end)

    envelopes = [
        Envelope(category_id=r.category_id, name=r.name, group_name=r.group_name)
        for r in await TagRepository(session).envelopes_tagged(
            budget_id, keys_counting_as(DISPENSABLE_KEY)
        )
    ]
    plan = await _envelope_months(session, budget_id, envelopes, months, end)
    rows = [
        DispensableRow(
            basket_id=r.basket_id,
            category_id=r.category_id,
            category_name=r.category_name,
            group_name=r.group_name,
            payee_id=r.payee_id,
            payee_name=r.payee_name,
            account_id=r.account_id,
            memo=r.memo,
            date=r.date,
            amount=r.amount,
        )
        for r in await repo.dispensable_rows(budget_id, previous.start if previous else start, end)
    ]
    now = within(rows, current)
    before = within(rows, previous) if previous else None
    monthly = month_lines(now, plan, months, today)
    return {
        "start_date": start,
        "end_date": end,
        "clamped": clamped,
        "tagged_category_count": len(envelopes),
        "current": asdict(figures(now)),
        "previous_start": previous.start if previous else None,
        "previous_end": previous.end if previous else None,
        "previous": asdict(figures(before)) if before is not None else None,
        "average_month": average_month(monthly),
        "assigned": sum((m.assigned for m in monthly), ZERO),
        "left": monthly[-1].left if monthly else ZERO,
        "over": sum((m.over for m in monthly), ZERO),
        "months_over": sum(1 for m in monthly if m.over > 0),
        "monthly": [asdict(x) for x in monthly],
        "categories": [asdict(x) for x in category_lines(now, before, envelopes, plan)],
        "payees": [asdict(x) for x in payee_lines(now, before)],
        "purchases": [asdict(x) for x in purchase_list(now)],
    }
