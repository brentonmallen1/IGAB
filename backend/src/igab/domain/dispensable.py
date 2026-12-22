"""The Dispensable report's arithmetic: how the small things add up.

Pure: rows in, figures out. The rows are `DISPENSABLE_ROW` — SPENDING in a
category tagged Dispensable, net of refunds — read once by
`TransactionRepository.dispensable_rows` over every window the report shows;
`services/dispensable.py` is the wiring.

Two kinds of figure, kept apart on purpose:

- **Spent** (`total`, a category's total, a month's bar) nets refunds, as the
  envelope's activity does: a returned $30 order is $30 not spent.
- **Purchases** (`purchases`, `average_purchase`, the small ones, a payee's
  count) count baskets. A basket is one transaction, its split legs together,
  and its amount is what its Dispensable legs came to, net of refunds the way
  the total is. One trip to the market with Coffee and Dining Out on the
  receipt is one purchase, not two. A basket that nets to money back (a
  refund) is not a purchase, and netting one into a count would make "how
  often" read lower for every return.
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

    #: The transaction the row belongs to: a split leg's parent, else itself.
    basket_id: uuid.UUID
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
    #: Baskets that spent (`baskets`).
    purchases: int
    #: What the purchases came to, over how many there were. None with no
    #: purchases: there is no average of nothing.
    average_purchase: Decimal | None
    #: Purchases strictly under the small-purchase limit, and what they came to.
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
    #: What the purchases came to (refund baskets left out, as the count is).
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


def baskets(rows: Iterable[DispensableRow]) -> list[Decimal]:
    """The purchases among these rows: each basket (`txn_filters.PURCHASE_ID`)
    summed, spent positive, keeping only the baskets that spent.

    Payee Analysis and Day Patterns group by the same id but count a refund as
    a visit too; here a refund is never a purchase (the module docstring)."""
    spent: dict[uuid.UUID, Decimal] = {}
    for r in rows:
        spent[r.basket_id] = spent.get(r.basket_id, ZERO) - r.amount
    return [x for x in spent.values() if x > 0]


def is_small(spent: Decimal, limit: Decimal = SMALL_PURCHASE_LIMIT) -> bool:
    """A purchase (spent positive, as `baskets` gives it) strictly under the limit."""
    return 0 < spent < limit


def within(rows: Iterable[DispensableRow], window: Window) -> list[DispensableRow]:
    return [r for r in rows if window.holds(r.date)]


def figures(
    rows: Sequence[DispensableRow], window: Window, limit: Decimal = SMALL_PURCHASE_LIMIT
) -> Figures:
    """The headline figures over one window."""
    inside = within(rows, window)
    purchases = baskets(inside)
    small = [x for x in purchases if is_small(x, limit)]
    gross = sum(purchases, ZERO)
    return Figures(
        total=_spent(inside),
        purchases=len(purchases),
        average_purchase=quantize_cents(gross / len(purchases)) if purchases else None,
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
            purchases=len(baskets(now.get(cid, []))),
        )
        for cid, (name, group) in names.items()
    ]
    return sorted(lines, key=lambda x: (-x.total, x.name))


def repeat_payees(
    rows: Sequence[DispensableRow], window: Window, limit: int = REPEAT_PAYEE_LIMIT
) -> list[PayeeLine]:
    """The payees bought from more than once in the window, most often first:
    the repeats nobody remembers individually.

    One purchase is not a repeat, so a payee seen once is not listed, and a
    split's legs are one purchase (`baskets`). A row with no payee names
    nothing and is left out."""
    seen: dict[uuid.UUID, tuple[str, list[DispensableRow]]] = {}
    for r in within(rows, window):
        if r.payee_id is not None:
            seen.setdefault(r.payee_id, (r.payee_name or "", []))[1].append(r)
    by_payee = {pid: (name, baskets(rs)) for pid, (name, rs) in seen.items()}
    lines = [
        PayeeLine(payee_id=pid, name=name, purchases=len(amounts), total=sum(amounts, ZERO))
        for pid, (name, amounts) in by_payee.items()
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
