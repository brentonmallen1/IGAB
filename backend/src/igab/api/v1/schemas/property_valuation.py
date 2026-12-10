import datetime
from decimal import Decimal
from typing import Literal

from pydantic import Field

from igab.api.v1.schemas.base import ApiModel
from igab.domain.dates import CheckCadence
from igab.domain.valuations import BlendMethod
from igab.integrations.realtyapi.parsers import PropertyDetails
from igab.integrations.realtyapi.providers import ProviderKey
from igab.services.provider_keys import KeySource


class ProviderOut(ApiModel):
    key: ProviderKey
    label: str
    #: Estimator keys this site's readings arrive under.
    estimators: list[str]
    #: Credits a routine check spends here, and once more on the first.
    per_check: int
    once: int


class PropertyValuationSettingsOut(ApiModel):
    #: Which key a check would use. The key itself is never served.
    key_source: KeySource
    #: Why a key cannot be stored on this budget (the server has no
    #: encryption key), or None.
    store_key_problem: str | None
    cadence: CheckCadence
    providers: list[ProviderKey]
    #: How the estimators become the figure recorded into the register.
    blend: BlendMethod
    catalog: list[ProviderOut]
    #: Every estimator's display name, keyed as the series are.
    estimator_labels: dict[str, str]
    #: Houses a scheduled check reads (tracking switched on).
    houses: int
    #: Credits one routine check of one house spends, and what the cadence
    #: spends a month across `houses`.
    check_cost: int
    monthly_cost: int
    credits_limit: int | None
    credits_remaining: int | None
    credits_seen_at: datetime.datetime | None


class PropertyValuationSettingsUpdate(ApiModel):
    cadence: CheckCadence | None = None
    providers: list[ProviderKey] | None = None
    blend: BlendMethod | None = None


class PropertyKeyUpdate(ApiModel):
    api_key: str = Field(min_length=8, max_length=200)


class ValuePointOut(ApiModel):
    date: datetime.date
    value: Decimal


class EstimatorSeriesOut(ApiModel):
    estimator: str
    label: str
    kind: Literal["value", "rent"]
    points: list[ValuePointOut]


class ProviderStatusOut(ApiModel):
    ok: bool
    error: str | None
    at: datetime.datetime


class PropertyProfileOut(ApiModel):
    address: str
    enabled: bool
    next_check_on: datetime.date | None
    last_checked_at: datetime.datetime | None
    last_error: str | None
    last_error_at: datetime.datetime | None
    #: Each site's latest outcome, keyed by provider.
    provider_status: dict[str, ProviderStatusOut]
    backfilled_at: datetime.datetime | None


class BlendsOut(ApiModel):
    median: list[ValuePointOut]
    mean: list[ValuePointOut]


class NetWorthStartOut(ApiModel):
    """How a tracked house's figure in net worth begins
    (`domain.valuations.counted_series`)."""

    #: The first day net worth counts the house.
    counted_from: datetime.date | None
    #: The first day an estimator has a figure.
    estimates_begin: datetime.date | None
    #: The price paid, when net worth counts it from the purchase until the
    #: estimates begin.
    paid: Decimal | None


class PropertyOut(ApiModel):
    """Everything the house's page draws from the online readings."""

    #: None until an address is given.
    profile: PropertyProfileOut | None
    #: One per estimator and kind, oldest point first.
    series: list[EstimatorSeriesOut]
    #: The budget's blend — which of `blends` is recorded into the register.
    blend: BlendMethod
    #: The estimators blended each way (`domain.valuations.blended_series`),
    #: the same arithmetic that records into the register. Served, so the
    #: line drawn is the figure recorded.
    blends: BlendsOut
    #: Facts, sale history and tax history merged across sites.
    details: PropertyDetails | None
    #: Where net worth starts counting the house, and why there — None with
    #: no purchase date or no estimate history.
    net_worth_start: NetWorthStartOut | None


class PropertyCheckOut(PropertyOut):
    #: Sites that answered in this check, and the ones that did not.
    landed: list[str]
    failed: dict[str, str]
    #: The value recorded into the register by this check, if any, and why
    #: not when it could have been.
    recorded_value: Decimal | None
    register_note: str | None


class PropertyProfileUpdate(ApiModel):
    #: Checked in `set_property` once its spacing is tidied (`ADDRESS_TOO_SHORT`).
    address: str = Field(max_length=300)
    enabled: bool = True
