import datetime
from decimal import Decimal
from typing import Literal

from pydantic import Field, model_validator

from igab.api.v1.schemas.base import ApiModel
from igab.api.v1.schemas.property_valuation import EstimatorSeriesOut
from igab.domain.dates import CheckCadence


class VehicleValuationSettingsOut(ApiModel):
    #: Which key a check would use. The key itself is never served.
    key_source: Literal["budget", "environment", "none"]
    #: Why a key cannot be stored on this budget, or None.
    store_key_problem: str | None
    cadence: CheckCadence
    #: Cars a scheduled check reads (tracking switched on).
    cars: int
    #: Credits one check of one car spends, and what the cadence spends a
    #: month across `cars`.
    check_cost: int
    monthly_cost: int
    credits_remaining: int | None
    #: When CarAPI says the allowance renews.
    credits_renew_at: datetime.datetime | None
    credits_seen_at: datetime.datetime | None
    #: CarAPI's list of the make and model names it knows.
    supported_list_url: str


class VehicleValuationSettingsUpdate(ApiModel):
    cadence: CheckCadence | None = None


class VehicleKeyUpdate(ApiModel):
    api_key: str = Field(min_length=8, max_length=200)


class VehicleDecodedOut(ApiModel):
    """What a VIN decode said beyond make, model and year."""

    engine_kw: int | None = None
    transmission: str | None = None
    body: str | None = None
    drivetrain: str | None = None
    color: str | None = None
    made_in: str | None = None


class VehicleProfileOut(ApiModel):
    make: str
    model: str
    year: int
    #: Set when the car was named by its VIN; make, model and year are then
    #: the decode's.
    vin: str | None
    fuel: str | None
    decoded: VehicleDecodedOut | None
    odometer_miles: int | None
    odometer_on: datetime.date | None
    enabled: bool
    next_check_on: datetime.date | None
    last_checked_at: datetime.datetime | None
    last_error: str | None
    last_error_at: datetime.datetime | None


class RangePointOut(ApiModel):
    date: datetime.date
    low: Decimal
    #: The best case: what was recorded into the register that day.
    high: Decimal


class VehicleOut(ApiModel):
    """Everything the car's page draws from the online readings."""

    #: None until the car is described.
    profile: VehicleProfileOut | None
    #: One per CarAPI figure, oldest point first.
    series: list[EstimatorSeriesOut]
    #: Low and high on each day read (`domain.valuations.daily_range`).
    range: list[RangePointOut]


class VehicleCheckOut(VehicleOut):
    #: The figures that landed in this check, by estimator, and why the rest
    #: did not.
    landed: list[str]
    failed: str | None
    recorded_value: Decimal | None
    register_note: str | None


#: The oldest model year CarAPI prices.
FIRST_YEAR = 1990


class VehicleProfileUpdate(ApiModel):
    """A car named by its VIN, or by year, make and model. With a VIN the
    three are the decode's and any sent are ignored."""

    #: Normalized and checked in the endpoint (`domain.vin`), which says why.
    vin: str | None = Field(default=None, max_length=40)
    make: str | None = Field(default=None, min_length=1, max_length=60)
    model: str | None = Field(default=None, min_length=1, max_length=100)
    #: Checked against next year in the endpoint, which knows the date.
    year: int | None = Field(default=None, ge=FIRST_YEAR)
    #: CarAPI takes up to 1,000,000 km.
    odometer_miles: int | None = Field(default=None, ge=0, le=600_000)
    odometer_on: datetime.date | None = None
    enabled: bool = True

    @model_validator(mode="after")
    def _named(self) -> "VehicleProfileUpdate":
        if not (self.vin or "").strip() and None in (self.make, self.model, self.year):
            raise ValueError("Give the car's VIN, or its year, make and model.")
        return self
