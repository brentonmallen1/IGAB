"""The Dispensable report's arithmetic: where the money that could have stayed
went, and whether it stayed within what was set aside for it.

Pure: rows in, figures out. The rows are `DISPENSABLE_ROW` — SPENDING in a
category tagged Dispensable, net of refunds — read once by
`TransactionRepository.dispensable_rows`; `EnvelopeMonth`s are the budget
page's own figures for the same envelopes, judged by `domain.plan`;
`services/dispensable.py` is the wiring.

Three kinds of figure, kept apart on purpose:

- **Spent** (`total` everywhere) nets refunds, as the envelope's activity
  does: a returned $30 order is $30 not spent. Every list adds up to the
  report's Spent — months, payees and categories each account for every row,
  which is what lets a large total be traced to the purchases behind it.
- **Purchases** (`purchases`, `average_purchase`, the purchase list) count
  baskets. A basket is one transaction, its split legs together, and its
  amount is what its Dispensable legs came to, net of refunds the way the
  total is. One trip to the market with Coffee and Dining Out on the receipt
  is one purchase, not two. A basket that nets to money back is a refund, not
  a purchase: netting one into the count would make "how often" read lower for
  every return.
- **Left and over** are the envelope's, not the month's. An envelope that
  saves 50 a month and spends 150 in the third spent three times that month's
  assignment and overspent nothing. So a month is over only by what its
  envelopes went negative by, money saved earlier included — the rule Plan vs
  Spent reads (`plan.envelope_outcome`).
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from igab.domain.dates import month_end, month_start
from igab.domain.money import quantize_cents

ZERO = Decimal("0")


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
    account_id: uuid.UUID
    #: The basket's memo: a split leg's is its parent's.
    memo: str | None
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
    #: Baskets that came to money back.
    refunds: int
    #: What the purchases came to, over how many there were. None with no
    #: purchases: there is no average of nothing.
    average_purchase: Decimal | None


@dataclass(frozen=True)
class Envelope:
    """A live category tagged Dispensable."""

    category_id: uuid.UUID
    name: str
    group_name: str


@dataclass(frozen=True)
class EnvelopeMonth:
    """One envelope's month, as the budget page and Plan vs Spent state it."""

    category_id: uuid.UUID
    month: date
    assigned: Decimal
    #: The budget page's Available at the month's end, negative when overspent.
    #: What makes saving visible: it climbs while an envelope is funded for a
    #: large purchase and drops when the purchase is made.
    left: Decimal
    #: How far negative it went, where that is far enough to be over
    #: (`plan.envelope_outcome`); zero otherwise.
    over: Decimal
    #: `left` was walked from the ledger: the budget page states none here.
    estimated: bool


@dataclass(frozen=True)
class Purchase:
    """One basket that spent."""

    #: The transaction to open.
    transaction_id: uuid.UUID
    account_id: uuid.UUID
    date: date
    payee_name: str | None
    memo: str | None
    category_ids: list[uuid.UUID]
    category_names: list[str]
    amount: Decimal


@dataclass(frozen=True)
class CategoryLine:
    category_id: uuid.UUID
    name: str
    group_name: str
    total: Decimal
    #: None when the report has no previous window to set it against.
    previous_total: Decimal | None
    purchases: int
    assigned: Decimal
    #: At the window's end. None for a deleted category, which has spending
    #: here and no envelope to hold anything.
    left: Decimal | None
    over: Decimal


@dataclass(frozen=True)
class PayeeLine:
    #: None for the rows that name no payee.
    payee_id: uuid.UUID | None
    name: str | None
    total: Decimal
    previous_total: Decimal | None
    purchases: int
    average_purchase: Decimal | None


@dataclass(frozen=True)
class MonthLine:
    month: date
    #: Spent in the month, net of refunds.
    total: Decimal
    purchases: int
    assigned: Decimal
    #: Every tagged envelope's Available at the month's end, added up.
    left: Decimal
    over: Decimal
    #: The month runs past the window's end: it is the month so far.
    partial: bool
    estimated: bool


def _spent(rows: Iterable[DispensableRow]) -> Decimal:
    return -sum((r.amount for r in rows), ZERO)


def _baskets(rows: Iterable[DispensableRow]) -> dict[uuid.UUID, list[DispensableRow]]:
    """The rows by the transaction they belong to (`txn_filters.PURCHASE_ID`).

    Payee Analysis and Day Patterns group by the same id but count a refund as
    a visit too; here a refund is never a purchase (the module docstring)."""
    out: dict[uuid.UUID, list[DispensableRow]] = {}
    for r in rows:
        out.setdefault(r.basket_id, []).append(r)
    return out


def within(rows: Iterable[DispensableRow], window: Window) -> list[DispensableRow]:
    return [r for r in rows if window.holds(r.date)]


def figures(rows: Iterable[DispensableRow]) -> Figures:
    """What these rows came to, and how many purchases they were: the one
    statement of it, for the window, a payee, a category and a month."""
    rows = list(rows)
    amounts = [_spent(basket) for basket in _baskets(rows).values()]
    bought = [x for x in amounts if x > 0]
    return Figures(
        total=_spent(rows),
        purchases=len(bought),
        refunds=sum(1 for x in amounts if x < 0),
        average_purchase=quantize_cents(sum(bought, ZERO) / len(bought)) if bought else None,
    )


def purchase_list(rows: Iterable[DispensableRow]) -> list[Purchase]:
    """Every purchase, largest first and newest first among equals."""
    out = []
    for basket_id, basket in _baskets(rows).items():
        amount = _spent(basket)
        if amount <= 0:
            continue
        first = basket[0]
        named = {r.category_id: r.category_name for r in basket}
        out.append(
            Purchase(
                transaction_id=basket_id,
                account_id=first.account_id,
                date=first.date,
                payee_name=first.payee_name,
                memo=first.memo,
                category_ids=list(named),
                category_names=list(named.values()),
                amount=amount,
            )
        )
    return sorted(out, key=lambda p: (-p.amount, -p.date.toordinal(), str(p.transaction_id)))


def average_month(months: Sequence[MonthLine]) -> Decimal | None:
    """Spent per complete month. The running month is never averaged in: a few
    days of it would read a steady habit as falling until the month closed.
    None when no month is complete."""
    complete = [m.total for m in months if not m.partial]
    return quantize_cents(sum(complete, ZERO) / len(complete)) if complete else None


def category_lines(
    now: Sequence[DispensableRow],
    before: Sequence[DispensableRow] | None,
    envelopes: Sequence[Envelope],
    plan: Sequence[EnvelopeMonth],
) -> list[CategoryLine]:
    """Every tagged envelope, and every other category with a row in either
    window, largest spend first. `before` is None with no window before.

    An envelope nothing was spent from still gets its line: dropping to zero
    is the change most worth seeing, and one saving up has money in it."""
    names = {e.category_id: (e.name, e.group_name) for e in envelopes}
    spent: dict[uuid.UUID, list[DispensableRow]] = {}
    earlier: dict[uuid.UUID, list[DispensableRow]] = {}
    for side, rows in ((spent, now), (earlier, before or [])):
        for r in rows:
            names.setdefault(r.category_id, (r.category_name, r.group_name))
            side.setdefault(r.category_id, []).append(r)
    months: dict[uuid.UUID, list[EnvelopeMonth]] = {}
    for m in sorted(plan, key=lambda m: m.month):
        months.setdefault(m.category_id, []).append(m)
    lines = []
    for cid, (name, group) in names.items():
        mine = figures(spent.get(cid, []))
        held = months.get(cid, [])
        lines.append(
            CategoryLine(
                category_id=cid,
                name=name,
                group_name=group,
                total=mine.total,
                previous_total=None if before is None else _spent(earlier.get(cid, [])),
                purchases=mine.purchases,
                assigned=sum((m.assigned for m in held), ZERO),
                left=held[-1].left if held else None,
                over=sum((m.over for m in held), ZERO),
            )
        )
    return sorted(lines, key=lambda x: (-x.total, x.name))


def payee_lines(
    now: Sequence[DispensableRow], before: Sequence[DispensableRow] | None
) -> list[PayeeLine]:
    """Every payee with a row in the window, most spent first. Rows that name
    no payee are one line, so the list adds up to Spent."""
    seen: dict[uuid.UUID | None, list[DispensableRow]] = {}
    for r in now:
        seen.setdefault(r.payee_id, []).append(r)
    earlier: dict[uuid.UUID | None, list[DispensableRow]] = {}
    for r in before or []:
        earlier.setdefault(r.payee_id, []).append(r)
    lines = []
    for pid, rows in seen.items():
        mine = figures(rows)
        lines.append(
            PayeeLine(
                payee_id=pid,
                name=rows[0].payee_name,
                total=mine.total,
                previous_total=None if before is None else _spent(earlier.get(pid, [])),
                purchases=mine.purchases,
                average_purchase=mine.average_purchase,
            )
        )
    return sorted(lines, key=lambda x: (-x.total, -x.purchases, x.name or ""))


def month_lines(
    rows: Sequence[DispensableRow],
    plan: Sequence[EnvelopeMonth],
    months: Sequence[date],
    today: date,
) -> list[MonthLine]:
    """One line for each of `months` (firsts of the month) — a month with
    nothing spent is a zero, not a missing line. The reader's own month is
    partial through its last day, as in `dates.complete_month_window`: that
    day is not over."""
    spent: dict[date, list[DispensableRow]] = {m: [] for m in months}
    for r in rows:
        spent[month_start(r.date)].append(r)
    held: dict[date, list[EnvelopeMonth]] = {m: [] for m in months}
    for e in plan:
        held[e.month].append(e)
    lines = []
    for m in months:
        mine = figures(spent[m])
        lines.append(
            MonthLine(
                month=m,
                total=mine.total,
                purchases=mine.purchases,
                assigned=sum((e.assigned for e in held[m]), ZERO),
                left=sum((e.left for e in held[m]), ZERO),
                over=sum((e.over for e in held[m]), ZERO),
                partial=today <= month_end(m),
                estimated=any(e.estimated for e in held[m]),
            )
        )
    return lines
