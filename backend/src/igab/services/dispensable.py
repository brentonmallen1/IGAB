"""The Dispensable report — the wiring.

The rows are `TransactionRepository.dispensable_rows` (`DISPENSABLE_ROW`), read
once over the window, the equal-length window before it and twelve months of
bars; the arithmetic is `domain.dispensable`. The window is the shared range
picker's, read the way Income Split reads it: through the reader's today, and
never before the budget's first month.
"""

import uuid
from dataclasses import asdict
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from igab.domain.dates import add_months, month_start, month_starts, previous_window
from igab.domain.dispensable import (
    DispensableRow,
    Window,
    category_lines,
    figures,
    monthly_totals,
    repeat_payees,
    yearly_pace,
)
from igab.domain.income_split import clamp_to_history, window_end_for
from igab.domain.money import SMALL_PURCHASE_LIMIT
from igab.domain.tag_implication import DISPENSABLE_KEY, keys_counting_as
from igab.repositories.tag_repo import TagRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.report_day import reader_today

#: How many months of bars, ending with the window's last month.
MONTHS_DRAWN = 12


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


async def dispensable(
    session: AsyncSession,
    budget_id: uuid.UUID,
    start: date,
    end: date,
    today: date | None = None,
) -> dict:
    """The report over [start, end]: what went to Dispensable envelopes, how
    often, and the same figures for the window before."""
    today = reader_today(today)
    repo = TransactionRepository(session)
    end = window_end_for(end, today)
    earliest = await repo.earliest_date(budget_id)
    start, clamped = clamp_to_history(start, earliest)
    current = Window(start, end)
    previous = _previous(current, earliest)

    first_bar = add_months(month_start(end), -(MONTHS_DRAWN - 1))
    if earliest is not None:
        first_bar = max(first_bar, month_start(earliest))
    months = month_starts(first_bar, end)

    since = min(start, first_bar, previous.start if previous else start)
    rows = [
        DispensableRow(
            basket_id=r.basket_id,
            category_id=r.category_id,
            category_name=r.category_name,
            group_name=r.group_name,
            payee_id=r.payee_id,
            payee_name=r.payee_name,
            date=r.date,
            amount=r.amount,
        )
        for r in await repo.dispensable_rows(budget_id, since, end)
    ]

    now = figures(rows, current)
    return {
        "start_date": start,
        "end_date": end,
        "clamped": clamped,
        "tagged_category_count": len(
            await TagRepository(session).get_category_ids_by_system_keys(
                budget_id, keys_counting_as(DISPENSABLE_KEY)
            )
        ),
        "small_purchase_limit": SMALL_PURCHASE_LIMIT,
        "current": asdict(now),
        "previous_start": previous.start if previous else None,
        "previous_end": previous.end if previous else None,
        "previous": asdict(figures(rows, previous)) if previous else None,
        "yearly_pace": yearly_pace(now.total, current),
        "categories": [asdict(x) for x in category_lines(rows, current, previous)],
        "repeat_payees": [asdict(x) for x in repeat_payees(rows, current)],
        "monthly": [asdict(x) for x in monthly_totals(rows, months, end)],
    }
