"""The Dispensable report's arithmetic: how the small things add up.

Pure: rows in, figures out. The rows are `DISPENSABLE_ROW` — SPENDING in a
category tagged Dispensable, net of refunds — read once by
`TransactionRepository.dispensable_rows` over every window the report shows;
`services/dispensable.py` is the wiring.

Two kinds of figure, kept apart on purpose:

- **Spent** (`total`, a category's total, a month's bar) nets refunds, as the
  envelope's activity does: a returned $30 order is $30 not spent.
- **Purchases** (`purchases`, `average_purchase`, the small ones, a payee's
  count) count outflow rows. A refund is not a purchase, and netting one into a
  count would make "how often" read lower for every return.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from igab.domain.dates import month_end, month_start
from igab.domain.money import SMALL_PURCHASE_LIMIT, quantize_cents

ZERO = Decimal("0")
DAYS_PER_YEAR = 365
#: How many repeat payees the report lists.
REPEAT_PAYEE_LIMIT = 10


@dataclass(frozen=True)
class DispensableRow:
    """One leaf row: a split leg is its own row, named by its basket's payee."""

    category_id: uuid.UUID
    category_name: str
    group_name: str
    payee_id: uuid.UUID | None
    payee_name: str | None
    date: date
    #: Signed as stored: an outflow is negative, a refund positive.
    amount: Decimal


@dataclass(frozen=True)
class Window:
    """[start, end], both inclusive. Empty when end is before start."""

    start: date
    end: date

    @property
    def days(self) -> int:
        return max((self.end - self.start).days + 1, 0)

    def holds(self, day: date) -> bool:
        return self.start <= day <= self.end


@dataclass(frozen=True)
class Figures:
    #: Spent, net of refunds: positive when more went out than came back.
    total: Decimal
    #: Outflow rows.
    purchases: int
    #: What the outflows came to, over how many there were. None with no
    #: purchases: there is no average of nothing.
    average_purchase: Decimal | None
    #: Outflows strictly under the small-purchase limit, and what they came to.
    small_count: int
    small_total: Decimal


@dataclass(frozen=True)
class CategoryLine:
    category_id: uuid.UUID
    name: str
    group_name: str
    total: Decimal
    #: None when the report has no previous window to set it against.
    previous_total: Decimal | None
    purchases: int


@dataclass(frozen=True)
class PayeeLine:
    payee_id: uuid.UUID
    name: str
    purchases: int
    #: What the purchases came to (outflows only, as the count is).
    total: Decimal


@dataclass(frozen=True)
class MonthTotal:
    month: date
    #: Spent in the month, net of refunds.
    total: Decimal
    #: The month runs past the window's end: it is the month so far.
    partial: bool


def _spent(rows: Iterable[DispensableRow]) -> Decimal:
    return -sum((r.amount for r in rows), ZERO)


def _outflows(rows: Iterable[DispensableRow]) -> list[Decimal]:
    return [-r.amount for r in rows if r.amount < 0]


def is_small(amount: Decimal, limit: Decimal = SMALL_PURCHASE_LIMIT) -> bool:
    """A purchase (an outflow) strictly under the limit."""
    return amount < 0 and -amount < limit


def within(rows: Iterable[DispensableRow], window: Window) -> list[DispensableRow]:
    return [r for r in rows if window.holds(r.date)]


def figures(
    rows: Sequence[DispensableRow], window: Window, limit: Decimal = SMALL_PURCHASE_LIMIT
) -> Figures:
    """The headline figures over one window."""
    inside = within(rows, window)
    outflows = _outflows(inside)
    small = [-r.amount for r in inside if is_small(r.amount, limit)]
    gross = sum(outflows, ZERO)
    return Figures(
        total=_spent(inside),
        purchases=len(outflows),
        average_purchase=quantize_cents(gross / len(outflows)) if outflows else None,
        small_count=len(small),
        small_total=sum(small, ZERO),
    )


def yearly_pace(total: Decimal, window: Window) -> Decimal:
    """What a year costs at this window's pace: total ÷ its days × 365.

    The figure that makes "it adds up" concrete — $6 a day reads as nothing,
    $2,190 a year does not. Zero for an empty window."""
    if window.days == 0:
        return ZERO
    return quantize_cents(total / window.days * DAYS_PER_YEAR)


def category_lines(
    rows: Sequence[DispensableRow], current: Window, previous: Window | None
) -> list[CategoryLine]:
    """Every category with a row in either window, largest spend first.

    A category spent on only before still gets its line: dropping to zero is
    the change most worth seeing."""
    names: dict[uuid.UUID, tuple[str, str]] = {}
    now: dict[uuid.UUID, list[DispensableRow]] = {}
    before: dict[uuid.UUID, list[DispensableRow]] = {}
    for r in rows:
        if current.holds(r.date):
            now.setdefault(r.category_id, []).append(r)
        elif previous is not None and previous.holds(r.date):
            before.setdefault(r.category_id, []).append(r)
        else:
            continue
        names[r.category_id] = (r.category_name, r.group_name)
    lines = [
        CategoryLine(
            category_id=cid,
            name=name,
            group_name=group,
            total=_spent(now.get(cid, [])),
            previous_total=_spent(before.get(cid, [])) if previous is not None else None,
            purchases=len(_outflows(now.get(cid, []))),
        )
        for cid, (name, group) in names.items()
    ]
    return sorted(lines, key=lambda x: (-x.total, x.name))


def repeat_payees(
    rows: Sequence[DispensableRow], window: Window, limit: int = REPEAT_PAYEE_LIMIT
) -> list[PayeeLine]:
    """The payees bought from more than once in the window, most often first:
    the repeats nobody remembers individually.

    One purchase is not a repeat, so a payee seen once is not listed. A row
    with no payee names nothing and is left out."""
    seen: dict[uuid.UUID, tuple[str, list[Decimal]]] = {}
    for r in within(rows, window):
        if r.payee_id is None or r.amount >= 0:
            continue
        seen.setdefault(r.payee_id, (r.payee_name or "", []))[1].append(-r.amount)
    lines = [
        PayeeLine(payee_id=pid, name=name, purchases=len(amounts), total=sum(amounts, ZERO))
        for pid, (name, amounts) in seen.items()
        if len(amounts) > 1
    ]
    lines.sort(key=lambda x: (-x.purchases, -x.total, x.name))
    return lines[:limit]


def monthly_totals(
    rows: Sequence[DispensableRow], months: Sequence[date], end: date
) -> list[MonthTotal]:
    """Spent per month for each of `months` (firsts of the month), through
    `end` — a month with nothing spent is a zero bar, not a missing one."""
    by_month: dict[date, Decimal] = {m: ZERO for m in months}
    for r in rows:
        if r.date > end:
            continue
        key = month_start(r.date)
        if key in by_month:
            by_month[key] -= r.amount
    return [MonthTotal(month=m, total=by_month[m], partial=end < month_end(m)) for m in months]
