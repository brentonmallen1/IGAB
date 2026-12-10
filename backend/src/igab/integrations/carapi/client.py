"""HTTP to CarAPI (carapi.dev): a car's estimated value.

Two figures a check, one credit each, both for a make, model and year in the
US market:

- `/v1/vehicle-valuation` — `valuationPrice`, adjusted for the odometer when
  one is given. CarAPI takes kilometres; the household's miles are converted
  here, once (`km`).
- `/v1/cost-of-ownership` — its `assumptions.currentValue`, fitted on live
  comparable listings with an average year's driving: a second opinion on the
  same car.

The higher is the car's **best case** and the lower the bottom of its range
(`services/vehicle_valuations.py`). Neither is a trim's value: CarAPI prices
the base model.

The key travels as the `token` query parameter — CarAPI documents no header
— so it is in every request URL. httpx logs request URLs at INFO, and that
logger is held at WARNING in `main.py` so neither the key nor RealtyAPI's
addresses reach the server's log. Neither is ever put into an error's text.

Every answer carries the allowance left in `X-RateLimit-Remaining` and its
renewal in `X-RateLimit-Reset`; the client keeps the newest pair. A spent
allowance answers 429 `{"code": "quota_exceeded", …}`, which the shared
reading (`provider_errors.classify`) tells as out of credits. A failed
request is billed too ("including the 404s and the 400s").
"""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx

from igab.integrations.provider_errors import (
    ErrorKind,
    ProviderError,
    Voice,
    classify,
    error_text,
)

BASE_URL = "https://api.carapi.dev/v1"
TIMEOUT_S = 30.0
COUNTRY = "US"
CURRENCY = "USD"
SITE = "CarAPI"
SUPPORTED_LIST_URL = "https://docs.carapi.dev/endpoints/vehicle-valuation/supported-vehicles"

#: Credits a check spends: the valuation and the cost of ownership.
CHECK_COST = 2

#: CarAPI's 403 is a missing or refused token, not a locked site.
VOICE = Voice(
    service="CarAPI",
    settings="Settings → Car values",
    codes={403: "auth"},
    not_found=(
        "CarAPI does not list this make, model and year. Use the names on its supported list."
    ),
)

KM_PER_MILE = Decimal("1.609344")


def km(miles: int) -> int:
    """The household's miles as the kilometres CarAPI takes, whole."""
    return int((Decimal(miles) * KM_PER_MILE).to_integral_value())


class CarAPIError(ProviderError):
    """One call could not be read, told in CarAPI's voice."""

    def __init__(self, kind: ErrorKind, code: int | None = None) -> None:
        super().__init__(VOICE, kind, SITE, code)


@dataclass(frozen=True)
class Allowance:
    remaining: int | None
    renews_at: datetime | None


@dataclass(frozen=True)
class Car:
    make: str
    model: str
    year: int
    miles: int | None = None


def _int_header(headers: httpx.Headers, name: str) -> int | None:
    raw = headers.get(name)
    try:
        return int(raw) if raw is not None else None
    except ValueError:
        return None


def _time_header(headers: httpx.Headers, name: str) -> datetime | None:
    raw = headers.get(name)
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def _money(raw: Any) -> Decimal | None:
    if isinstance(raw, bool) or not isinstance(raw, int | float | str):
        return None
    try:
        value = Decimal(str(raw))
    except ArithmeticError:
        return None
    return value if value > 0 else None


def parse_valuation(payload: Any) -> Decimal:
    """`valuationPrice`, in US dollars, or the reason it cannot be read."""
    if not isinstance(payload, dict):
        raise CarAPIError("bad_response")
    if payload.get("currency") not in (None, CURRENCY):
        raise CarAPIError("bad_response")
    value = _money(payload.get("valuationPrice"))
    if value is None:
        raise CarAPIError("bad_response")
    return value


def parse_ownership(payload: Any) -> Decimal:
    """`assumptions.currentValue`, in US dollars."""
    assumptions = payload.get("assumptions") if isinstance(payload, dict) else None
    if not isinstance(assumptions, dict):
        raise CarAPIError("bad_response")
    if assumptions.get("currency") not in (None, CURRENCY):
        raise CarAPIError("bad_response")
    value = _money(assumptions.get("currentValue"))
    if value is None:
        raise CarAPIError("bad_response")
    return value


class CarAPIClient:
    """One check's worth of requests. Use as `async with`; `transport` is for
    tests (`httpx.MockTransport`)."""

    def __init__(self, token: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._token = token
        self._transport = transport
        self._http: httpx.AsyncClient | None = None
        #: The newest allowance any response reported.
        self.allowance: Allowance | None = None

    async def __aenter__(self) -> "CarAPIClient":
        self._http = httpx.AsyncClient(timeout=TIMEOUT_S, transport=self._transport)
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def _get(self, path: str, params: dict[str, str]) -> Any:
        assert self._http is not None, "use CarAPIClient as `async with`"
        try:
            response = await self._http.get(
                f"{BASE_URL}{path}", params={**params, "token": self._token}
            )
        except httpx.HTTPError as exc:
            raise CarAPIError("unavailable") from exc
        remaining = _int_header(response.headers, "x-ratelimit-remaining")
        renews_at = _time_header(response.headers, "x-ratelimit-reset")
        if remaining is not None or renews_at is not None:
            self.allowance = Allowance(remaining, renews_at)
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if response.status_code != 200:
            kind = classify(VOICE, response.status_code, error_text(payload), remaining)
            raise CarAPIError(kind, response.status_code)
        if payload is None or (isinstance(payload, dict) and payload.get("error")):
            raise CarAPIError("bad_response")
        return payload

    def _car(self, car: Car) -> dict[str, str]:
        return {
            "make": car.make.strip().lower(),
            "model": car.model.strip().lower(),
            "year": str(car.year),
            "country": COUNTRY,
        }

    async def valuation(self, car: Car) -> Decimal:
        params = self._car(car)
        if car.miles is not None:
            params["mileage"] = str(km(car.miles))
        return parse_valuation(await self._get("/vehicle-valuation", params))

    async def ownership(self, car: Car) -> Decimal:
        params = {**self._car(car), "currency": CURRENCY}
        return parse_ownership(await self._get("/cost-of-ownership", params))
