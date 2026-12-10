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

A car may instead be named by its VIN: `/v1/vin-decode/{vin}`, one credit,
once, gives the make, model, model year and fuel a check then asks with,
and the engine, transmission and body shown on the car's page. Only the
fuel reaches the two figures (see `VALUATION_FUELS`).

The key travels as the `token` query parameter — CarAPI documents no header
— so it is in every request URL. httpx logs request URLs at INFO, and that
logger is held at WARNING in `main.py` so neither the key, a VIN, nor
RealtyAPI's addresses reach the server's log. Neither is ever put into an error's text.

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
#: Credits a VIN decode spends. A car is decoded once, when its VIN is given.
DECODE_COST = 1
#: CarAPI advises up to 90 s for a VIN it has not decoded before.
DECODE_TIMEOUT_S = 90.0

#: The fuels each endpoint accepts. A decoded fuel outside an endpoint's
#: list is not sent to it. Engine power (`kw`) is never sent: a live probe
#: (2026-12-10) found it narrows a US valuation to nothing — a 404, billed —
#: and leaves the US cost of ownership unchanged. Fuel alone refines the
#: valuation.
VALUATION_FUELS = frozenset({"petrol", "diesel", "electric", "hybrid", "lpg", "cng", "hydrogen"})
OWNERSHIP_FUELS = frozenset({"petrol", "diesel", "electric", "hybrid", "phev", "lpg"})

#: CarAPI's 403 is a missing or refused token, not a locked site.
VOICE = Voice(
    service="CarAPI",
    settings="Settings → Car values",
    codes={403: "auth"},
    not_found=(
        "CarAPI does not list this make, model and year. Use the names on its supported list."
    ),
)

#: A VIN CarAPI cannot read: 400 is a malformed one, 404 one it does not know.
DECODE_VOICE = Voice(
    service="CarAPI",
    settings="Settings → Car values",
    codes={403: "auth", 400: "not_found"},
    not_found=(
        "CarAPI could not decode this VIN. Check it, or give the year, make and model instead."
    ),
)


def slug(name: str) -> str:
    """A make or model as CarAPI's supported list spells it: lower case,
    words joined by hyphens ("3 Series" → "3-series"). Sent with a space,
    it is a billed 404."""
    return "-".join(name.lower().split())


KM_PER_MILE = Decimal("1.609344")


def km(miles: int) -> int:
    """The household's miles as the kilometres CarAPI takes, whole."""
    return int((Decimal(miles) * KM_PER_MILE).to_integral_value())


class CarAPIError(ProviderError):
    """One call could not be read, told in CarAPI's voice."""

    def __init__(self, kind: ErrorKind, code: int | None = None, voice: Voice = VOICE) -> None:
        super().__init__(voice, kind, SITE, code)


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
    #: From a decoded VIN; sent where the endpoint accepts it.
    fuel: str | None = None


@dataclass(frozen=True)
class Decoded:
    """What a VIN decode says about a car. The make, model, year and fuel
    are what a check asks with; the rest is shown on the car's page."""

    make: str
    model: str
    year: int | None
    fuel: str | None = None
    engine_kw: int | None = None
    transmission: str | None = None
    body: str | None = None
    drivetrain: str | None = None
    color: str | None = None
    made_in: str | None = None

    def details(self) -> dict[str, str | int]:
        """The facts beyond make, model and year, for the profile's
        `decoded` column; the absent ones left out."""
        facts = {
            "engine_kw": self.engine_kw,
            "transmission": self.transmission,
            "body": self.body,
            "drivetrain": self.drivetrain,
            "color": self.color,
            "made_in": self.made_in,
        }
        return {k: v for k, v in facts.items() if v is not None}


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


def _text(raw: Any) -> str | None:
    return raw.strip() or None if isinstance(raw, str) else None


def _label(raw: Any) -> str | None:
    """A decoded fact in words: some arrive as codes (`ALL_WHEEL_DRIVE`),
    which read as "all wheel drive". Plain text and initials ("SUV") stay."""
    text = _text(raw)
    return text.replace("_", " ").lower() if text and "_" in text else text


def parse_decode(payload: Any) -> Decoded:
    """`specifications` and `manufacturer`. The model year is the year of
    `registrationDate`, which a decode gives as the model year's first day."""
    spec = payload.get("specifications") if isinstance(payload, dict) else None
    if not isinstance(spec, dict):
        raise CarAPIError("bad_response", voice=DECODE_VOICE)
    make, model = _text(spec.get("make")), _text(spec.get("model"))
    if make is None or model is None:
        raise CarAPIError("not_found", voice=DECODE_VOICE)
    registered = _text(spec.get("registrationDate")) or ""
    year = int(registered[:4]) if registered[:4].isdigit() else None
    power = spec.get("enginePower")
    kw = (
        int(power)
        if isinstance(power, int | float)
        and not isinstance(power, bool)
        and power > 0
        and spec.get("enginePowerUnit") in (None, "kW")
        else None
    )
    fuel = _text(spec.get("fuel"))
    maker = payload.get("manufacturer")
    return Decoded(
        make=make,
        model=model,
        year=year,
        fuel=fuel.lower() if fuel else None,
        engine_kw=kw,
        transmission=_label(spec.get("transmission")),
        body=_label(spec.get("bodyStyle")),
        drivetrain=_label(spec.get("drivetrain")),
        color=_label(spec.get("color")),
        made_in=_text(maker.get("country")) if isinstance(maker, dict) else None,
    )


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

    async def _get(
        self,
        path: str,
        params: dict[str, str],
        *,
        voice: Voice = VOICE,
        timeout: float | None = None,
    ) -> Any:
        assert self._http is not None, "use CarAPIClient as `async with`"
        try:
            response = await self._http.get(
                f"{BASE_URL}{path}",
                params={**params, "token": self._token},
                **({"timeout": timeout} if timeout is not None else {}),
            )
        except httpx.HTTPError as exc:
            raise CarAPIError("unavailable", voice=voice) from exc
        remaining = _int_header(response.headers, "x-ratelimit-remaining")
        renews_at = _time_header(response.headers, "x-ratelimit-reset")
        if remaining is not None or renews_at is not None:
            self.allowance = Allowance(remaining, renews_at)
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if response.status_code != 200:
            kind = classify(voice, response.status_code, error_text(payload), remaining)
            raise CarAPIError(kind, response.status_code, voice=voice)
        if payload is None or (isinstance(payload, dict) and payload.get("error")):
            raise CarAPIError("bad_response", voice=voice)
        return payload

    def _car(self, car: Car) -> dict[str, str]:
        return {
            "make": slug(car.make),
            "model": slug(car.model),
            "year": str(car.year),
            "country": COUNTRY,
        }

    async def valuation(self, car: Car) -> Decimal:
        params = self._car(car)
        if car.miles is not None:
            params["mileage"] = str(km(car.miles))
        if car.fuel in VALUATION_FUELS:
            params["fuel"] = car.fuel
        return parse_valuation(await self._get("/vehicle-valuation", params))

    async def ownership(self, car: Car) -> Decimal:
        params = {**self._car(car), "currency": CURRENCY}
        if car.fuel in OWNERSHIP_FUELS:
            params["fuel"] = car.fuel
        return parse_ownership(await self._get("/cost-of-ownership", params))

    async def decode(self, vin: str) -> Decoded:
        """The car a VIN names. `vin` is already normalized
        (`domain.vin.read_vin`), so it is safe in the path."""
        payload = await self._get(
            f"/vin-decode/{vin}", {}, voice=DECODE_VOICE, timeout=DECODE_TIMEOUT_S
        )
        return parse_decode(payload)
