"""A house's estimated value: several estimators, one blended figure.

RealtyAPI reaches five independent valuation models for a US house — Zillow's
Zestimate, Redfin's estimate, and the three Realtor.com shows (Quantarium,
Cotality, Collateral Analytics). Each keeps its own dated series
(`AssetValuation`); the household sees every line plus the median and the
mean, and the one the budget chose (`BlendMethod`) is what reaches the value
register and so net worth.

The median is the default because one model running well off the others
is normal, not rare: on the house the feature was built against, Cotality
read about a fifth below the other four, which dragged the mean below the
price the house sold for while the median sat with the pack.

Both weigh each ESTIMATOR equally, not each site: Realtor.com's three are
three separate models that one page happens to show, not one opinion
counted three times. A series whose newest figure is older than
`STALE_AFTER_DAYS` on the day asked about drops out rather than pulling the
figure toward last season's number — Zillow's backfill is monthly, Realtor's
roughly monthly, so a live series always has a point inside the window.

Before the first check, the history counts in net worth from the day the
house was bought (`counted_series`) — the price paid until the estimates
begin, when it is known — and estimates from before then are about someone
else's house.

Pure: no session, no I/O. The service, the served chart and net worth all
call this, so the line drawn, the figure recorded and the figure counted
are the same arithmetic.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from statistics import median
from typing import Literal, get_args

from igab.domain.money import quantize_cents

#: A series' figure stops counting toward the average this many days after
#: its date.
STALE_AFTER_DAYS = 45

#: How the estimators' figures on a day become one.
BlendMethod = Literal["median", "mean"]
BLEND_METHODS: tuple[BlendMethod, ...] = get_args(BlendMethod)
DEFAULT_BLEND: BlendMethod = "median"

#: The source the blended estimate is recorded under in the value register.
ESTIMATE_SOURCE = "estimate"


def blend_method(stored: str | None) -> BlendMethod:
    """A stored blend read as one of `BLEND_METHODS` — the default for
    anything else, including no settings row at all."""
    return next((m for m in BLEND_METHODS if m == stored), DEFAULT_BLEND)


@dataclass(frozen=True, order=True)
class ValuePoint:
    date: date
    value: Decimal


def latest_on(points: Sequence[ValuePoint], day: date, stale_after: int) -> Decimal | None:
    """The series' newest figure on or before `day`, if it is no older than
    `stale_after` days. `points` in any order."""
    best: ValuePoint | None = None
    for p in points:
        if p.date <= day and (best is None or p.date > best.date):
            best = p
    if best is None or (day - best.date).days > stale_after:
        return None
    return best.value


def blend_on(
    series: Mapping[str, Sequence[ValuePoint]],
    day: date,
    *,
    method: BlendMethod,
    stale_after: int = STALE_AFTER_DAYS,
) -> Decimal | None:
    """Every estimator's current figure on `day`, blended by `method` to
    the cent, or None when no estimator has one. An even count's median is
    the mean of the middle two. Figures at or below zero are not estimates
    of a house and are refused upstream; one reaching here raises rather
    than blending a house down to nothing."""
    figures: list[Decimal] = []
    for name, points in series.items():
        figure = latest_on(points, day, stale_after)
        if figure is None:
            continue
        if figure <= 0:
            raise ValueError(f"{name} has a non-positive estimate on {day}: {figure}")
        figures.append(figure)
    if not figures:
        return None
    if method == "median":
        return quantize_cents(median(figures))
    return quantize_cents(sum(figures, Decimal(0)) / len(figures))


def blended_series(
    series: Mapping[str, Sequence[ValuePoint]],
    days: Iterable[date] | None = None,
    *,
    method: BlendMethod,
    stale_after: int = STALE_AFTER_DAYS,
) -> list[ValuePoint]:
    """A blended line: `blend_on` at each day in `days` — by default every
    day any estimator has a point — skipping days with no live estimator."""
    if days is None:
        days = {p.date for points in series.values() for p in points}
    out: list[ValuePoint] = []
    for day in sorted(set(days)):
        value = blend_on(series, day, method=method, stale_after=stale_after)
        if value is not None:
            out.append(ValuePoint(day, value))
    return out


@dataclass(frozen=True)
class RegisterPoint:
    """A point in an asset's value register, and whether a check recorded
    it (an estimate) or a person typed it."""

    date: date
    value: Decimal
    estimated: bool


@dataclass(frozen=True)
class CountedSeries:
    """What net worth reads for a house, and how it begins — served so the
    house page can say why it starts where it does."""

    points: list[ValuePoint]
    #: The first day an estimator has a figure, by the chosen blend.
    estimates_begin: date | None
    #: The price paid, when it is what the series opens with.
    paid: Decimal | None

    @property
    def counted_from(self) -> date | None:
        return self.points[0].date if self.points else None


def counted_series(
    register: Sequence[RegisterPoint],
    estimates: Mapping[str, Sequence[ValuePoint]],
    *,
    method: BlendMethod,
    bought_on: date | None,
    paid: Decimal | None,
    stale_after: int = STALE_AFTER_DAYS,
) -> CountedSeries:
    """The series net worth reads for an asset with an estimate history.

    The register as it stands, and before the first check (its first
    estimated point) the history from the day it was bought: the price paid
    on that day when it is known, then the blend on every estimator date. A
    house bought before the estimates begin counts the price paid until they
    do, or — with no price — from the first estimate. A value typed into the
    register wins on its own day, and the newest dated figure counts from
    there, as it does anywhere in the register.

    Nothing from before the purchase: those estimates are about someone
    else's house. With no purchase date, or no check yet, the register is
    all there is.
    """
    blend = blended_series(estimates, method=method, stale_after=stale_after)
    estimates_begin = blend[0].date if blend else None
    started = next((p.date for p in register if p.estimated), None)
    history: list[ValuePoint] = []
    paid_point: ValuePoint | None = None
    if bought_on is not None and started is not None and bought_on < started:
        days = {p.date for p in blend if bought_on < p.date < started}
        # The price paid fills only the years the estimates do not reach;
        # once they begin, the purchase day reads the blend like any other.
        if paid is not None and (estimates_begin is None or bought_on < estimates_begin):
            paid_point = ValuePoint(bought_on, paid)
            history.append(paid_point)
        else:
            days.add(bought_on)
        history += blended_series(estimates, days, method=method, stale_after=stale_after)
    typed = {p.date for p in register}
    kept = [p for p in history if p.date not in typed]
    return CountedSeries(
        points=sorted([*kept, *(ValuePoint(p.date, p.value) for p in register)]),
        estimates_begin=estimates_begin,
        paid=paid if paid_point in kept else None,
    )


@dataclass(frozen=True)
class RangePoint:
    date: date
    low: Decimal
    high: Decimal


def daily_range(series: Mapping[str, Sequence[ValuePoint]]) -> list[RangePoint]:
    """The lowest and highest figure the estimators gave on each day any of
    them gave one, oldest first. A car's two CarAPI figures are a range, not
    a blend: the high end is its best case, the figure recorded."""
    by_day: dict[date, list[Decimal]] = {}
    for points in series.values():
        for p in points:
            by_day.setdefault(p.date, []).append(p.value)
    return [RangePoint(d, min(v), max(v)) for d, v in sorted(by_day.items())]
