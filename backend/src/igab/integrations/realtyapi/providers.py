"""What each site costs and what it yields — the one table the settings'
cost estimate, the chart's labels and the check itself all read.

Costs are RealtyAPI credits, measured against the live API (2026-12): every
call below cost one. A check spends `per_check` per site; linking a house
spends `once` more per site, the first time (Redfin's id lookup, Zillow's two
ten-year histories).

Homes.com and Trulia are on RealtyAPI too and are left out on purpose: their
pages carry no estimate of their own, only the sale and tax history Zillow
already gives.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal, get_args

ProviderKey = Literal["zillow", "redfin", "realtor"]
PROVIDER_KEYS: tuple[ProviderKey, ...] = get_args(ProviderKey)


@dataclass(frozen=True)
class Provider:
    key: ProviderKey
    label: str
    #: Estimator keys this site's readings arrive under.
    estimators: tuple[str, ...]
    per_check: int
    once: int


PROVIDERS: dict[ProviderKey, Provider] = {
    "zillow": Provider("zillow", "Zillow", ("zillow",), per_check=1, once=2),
    "redfin": Provider("redfin", "Redfin", ("redfin",), per_check=1, once=1),
    "realtor": Provider(
        "realtor",
        "Realtor.com",
        ("quantarium", "cotality", "collateral"),
        per_check=1,
        once=0,
    ),
}

#: How each estimator is named on the chart and in the register. An
#: estimator Realtor.com starts showing that is not listed here is still
#: kept and drawn, under its own key.
ESTIMATOR_LABELS: dict[str, str] = {
    "zillow": "Zestimate",
    "redfin": "Redfin Estimate",
    "quantarium": "Quantarium",
    "cotality": "Cotality",
    "collateral": "Collateral Analytics",
}

#: Checks a month at each cadence, for the cost estimate — a year's checks
#: over twelve, so "weekly" is 52/12, not four.
CHECKS_PER_MONTH: dict[str, float] = {
    "off": 0.0,
    "daily": 365 / 12,
    "weekly": 52 / 12,
    "monthly": 1.0,
}


def check_cost(providers: Iterable[str]) -> int:
    """Credits one routine check of one house spends."""
    return sum(PROVIDERS[p].per_check for p in providers if p in PROVIDERS)


def link_cost(providers: Iterable[str]) -> int:
    """Credits the first check of a house spends on top of `check_cost`."""
    return sum(PROVIDERS[p].once for p in providers if p in PROVIDERS)


def monthly_cost(providers: Iterable[str], cadence: str, houses: int) -> int:
    """Credits a month the cadence spends across `houses`, rounded up."""
    per = check_cost(providers) * CHECKS_PER_MONTH.get(cadence, 0.0) * houses
    return int(-(-per // 1))
