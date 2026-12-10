"""HTTP to RealtyAPI.

Every site lives on its own host (`https://<site>.realtyapi.io`) behind one
key in the `x-realtyapi-key` header. Every response, including a failed one,
carries the account's credit balance in `x-credits-limit` /
`x-credits-remaining`; the client keeps the newest pair so the settings can
show what the cadence is spending.

**A failure often arrives as HTTP 200.** The sites answer a bad request with
`{"message": "400: address required …"}` and status 200 — and still bill it.
So success is decided from the body as well as the status: a `message` that
starts with a three-digit code other than 200, a `status` other than
"success", or an `error` key is a failure, whatever the status line said.

Neither the key nor the address is ever logged or put into an error's text:
the address is a house the household lives in, and error texts are stored
and shown.
"""

import re
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from igab.domain.exceptions import IGABError

API_KEY_HEADER = "x-realtyapi-key"
TIMEOUT_S = 60.0

ErrorKind = Literal[
    "auth", "locked", "credits", "rate", "not_found", "unavailable", "bad_response", "failed"
]

_MESSAGES: dict[ErrorKind, str] = {
    "auth": "The RealtyAPI key was refused. Check the key in Settings → Property values.",
    "locked": "This key cannot use {site}. Unlock it on your RealtyAPI account.",
    "credits": "The RealtyAPI account is out of credits until it renews.",
    "rate": "RealtyAPI asked to slow down. The next check will try again.",
    "not_found": "{site} has no house at this address.",
    "unavailable": "{site} did not answer. The next check will try again.",
    "bad_response": "{site} answered in a shape this version does not read.",
    "failed": "{site} could not be read ({code}).",
}

_CODE = re.compile(r"^\s*(\d{3})\s*:")


class RealtyAPIError(IGABError):
    """One site could not be read. `kind` is what the household can act on;
    the text is fit to store and show (no key, no address)."""

    def __init__(self, kind: ErrorKind, site: str, code: int | None = None) -> None:
        self.kind = kind
        self.site = site
        self.code = code
        super().__init__(_MESSAGES[kind].format(site=site, code=code or "no status"))


@dataclass(frozen=True)
class Credits:
    limit: int | None
    remaining: int | None


def _int_header(headers: httpx.Headers, name: str) -> int | None:
    raw = headers.get(name)
    try:
        return int(raw) if raw is not None else None
    except ValueError:
        return None


def _kind_for(code: int) -> ErrorKind:
    if code == 401:
        return "auth"
    if code == 403:
        return "locked"
    if code == 402:
        return "credits"
    if code == 429:
        return "rate"
    if code == 404:
        return "not_found"
    if code >= 500:
        return "unavailable"
    return "failed"


def failure_in_body(payload: Any) -> int | None:
    """The failure a 200 body reports, as a status code — None when the body
    reads as a success. See the module docstring for the three spellings."""
    if not isinstance(payload, dict):
        return 0
    if "error" in payload and payload["error"]:
        return 400
    message = payload.get("message")
    if isinstance(message, str):
        found = _CODE.match(message)
        if found and int(found.group(1)) != 200:
            return int(found.group(1))
    status = payload.get("status")
    if isinstance(status, str) and status.lower() not in ("success", "ok"):
        return 400
    return None


#: Site name as the household reads it, by host prefix.
SITE_NAMES = {"zillow": "Zillow", "redfin": "Redfin", "realtor": "Realtor.com"}


class RealtyAPIClient:
    """One check's worth of requests. Use as `async with`; `transport` is
    for tests (`httpx.MockTransport`)."""

    def __init__(self, api_key: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._key = api_key
        self._transport = transport
        self._http: httpx.AsyncClient | None = None
        #: The newest balance any response reported.
        self.credits: Credits | None = None

    async def __aenter__(self) -> "RealtyAPIClient":
        self._http = httpx.AsyncClient(
            timeout=TIMEOUT_S, transport=self._transport, headers={API_KEY_HEADER: self._key}
        )
        return self

    async def __aexit__(self, *exc: object) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def _get(self, site: str, path: str, params: dict[str, str]) -> dict[str, Any]:
        assert self._http is not None, "use RealtyAPIClient as `async with`"
        name = SITE_NAMES.get(site, site)
        try:
            response = await self._http.get(f"https://{site}.realtyapi.io{path}", params=params)
        except httpx.HTTPError as exc:
            raise RealtyAPIError("unavailable", name) from exc
        limit = _int_header(response.headers, "x-credits-limit")
        remaining = _int_header(response.headers, "x-credits-remaining")
        if limit is not None or remaining is not None:
            self.credits = Credits(limit, remaining)
        if response.status_code != 200:
            raise RealtyAPIError(_kind_for(response.status_code), name, response.status_code)
        try:
            payload = response.json()
        except ValueError as exc:
            raise RealtyAPIError("bad_response", name) from exc
        code = failure_in_body(payload)
        if code is not None:
            raise RealtyAPIError(_kind_for(code) if code else "bad_response", name, code or None)
        return payload

    # ── the five calls a check makes ─────────────────────────────────────────

    async def zillow_property(self, address: str) -> dict[str, Any]:
        return await self._get("zillow", "/pro/byaddress", {"propertyaddress": address})

    async def zillow_chart(self, zpid: str, which: str) -> dict[str, Any]:
        """`which`: 'zestimate_history' | 'rent_zestimate_history' — ten
        years, monthly."""
        return await self._get(
            "zillow", "/graph_charts", {"which": which, "recent_first": "True", "byzpid": zpid}
        )

    async def redfin_lookup(self, address: str) -> dict[str, Any]:
        return await self._get("redfin", "/detailsbyaddress", {"property_address": address})

    async def redfin_avm(self, property_id: str, listing_id: str) -> dict[str, Any]:
        return await self._get(
            "redfin", "/avm", {"property_id": property_id, "listing_id": listing_id}
        )

    async def realtor_property(self, address: str) -> dict[str, Any]:
        return await self._get("realtor", "/details/byaddress", {"address": address})
