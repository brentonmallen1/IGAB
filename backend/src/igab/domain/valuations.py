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

Before the first check, the blended history counts in net worth from the
day the house was bought (`history_points`): estimates from before then
are about someone else's house.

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


def history_points(
    series: Mapping[str, Sequence[ValuePoint]],
    *,
    method: BlendMethod,
    since: date | None,
    until: date | None,
    stale_after: int = STALE_AFTER_DAYS,
) -> list[ValuePoint]:
    """The blended estimate history a house counts in net worth before its
    register begins: from `since` (the day it was bought) up to but not
    including `until` (its first register point).

    A point on `since` itself, so the house enters on the day it was bought
    rather than at the next estimator date; then the blend on every
    estimator date inside the window. Nothing without both bounds or when
    the window is empty — a house with no purchase date, or one first
    valued on the day it was bought, counts from its register as before."""
    if since is None or until is None or since >= until:
        return []
    days = {since} | {
        p.date for points in series.values() for p in points if since < p.date < until
    }
    return blended_series(series, days, method=method, stale_after=stale_after)
