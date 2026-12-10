"""What a paid valuation API's failure means, in words the household can act on.

RealtyAPI (house values) and CarAPI (car values) fail the same handful of
ways — a refused key, a spent quota, a rate limit, nothing at that address or
model, a site that did not answer — and say so inconsistently: in the status
code, in the body of a 200, or only in the words. One reading of all three,
so the two services cannot drift into telling the same story two ways.

**Words about credits decide first**, then a balance of 0 on a 403 or 429,
then the error's other words, then the status code. A quota message under a
403 or a 429 would otherwise have told the household to unlock a site or to
wait a minute. The service's text itself is never shown: it is the service's
wording, and it may echo the request (an address, a key).

Each service brings its `Voice`: its name, where its key is set, and what its
status codes mean where they differ (RealtyAPI's 403 is a site the key cannot
use; CarAPI's is a bad token).
"""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

from igab.domain.exceptions import IGABError

ErrorKind = Literal[
    "auth", "locked", "credits", "rate", "not_found", "unavailable", "bad_response", "failed"
]

#: The service's own words for a failure, read before its status code. First
#: match wins; credits before rate, because "exceeded the monthly quota" is
#: not a request to slow down.
_TEXT_KINDS: tuple[tuple[re.Pattern[str], ErrorKind], ...] = (
    (re.compile(r"credit|quota|payment|billing|subscri|upgrade your plan", re.I), "credits"),
    (re.compile(r"rate.?limit|too many requests|slow down|throttl", re.I), "rate"),
    (re.compile(r"api.?key|token|unauthori[sz]ed", re.I), "auth"),
)

_DEFAULT_CODES: Mapping[int, ErrorKind] = {
    401: "auth",
    402: "credits",
    403: "locked",
    404: "not_found",
    429: "rate",
}


@dataclass(frozen=True)
class Voice:
    """How one service's failures are told."""

    #: "RealtyAPI", "CarAPI".
    service: str
    #: Where the household sets the key: "Settings → Property values".
    settings: str
    #: Status codes whose meaning differs from the default.
    codes: Mapping[int, ErrorKind] = field(default_factory=dict)
    #: What "not found" means for this service, with {site}.
    not_found: str = "{site} has nothing at this address."

    def kind_for(self, code: int) -> ErrorKind:
        if code in self.codes:
            return self.codes[code]
        if code in _DEFAULT_CODES:
            return _DEFAULT_CODES[code]
        if code >= 500:
            return "unavailable"
        return "failed"

    def message(self, kind: ErrorKind, site: str, code: int | None = None) -> str:
        shown = f" (error {code})" if code else ""
        texts: dict[ErrorKind, str] = {
            "auth": f"The {self.service} key was refused. Check the key in {self.settings}.",
            "locked": f"This key cannot use {site}. Unlock it on your {self.service} account.",
            "credits": (
                f"The {self.service} account has used all its credits for this billing period. "
                f"Checks start again when the credits renew, or add more on your "
                f"{self.service} account."
            ),
            "rate": (
                f"{self.service} is limiting requests right now. The next check will try again."
            ),
            "not_found": self.not_found.format(site=site),
            "unavailable": f"{site} did not answer. The next check will try again.",
            "bad_response": f"{site} answered in a shape this version does not read.",
            "failed": f"{site} could not be read{shown}. The next check will try again.",
        }
        return texts[kind]


def error_text(payload: Any) -> str:
    """The words a failed response gave, for classifying only."""
    if not isinstance(payload, dict):
        return ""
    parts = [payload.get(k) for k in ("error", "message", "detail", "code")]
    return " ".join(p for p in parts if isinstance(p, str))


def classify(voice: Voice, code: int, text: str, remaining: int | None) -> ErrorKind:
    """What a failure is: words about credits, then a spent balance on a
    403/429, then its other words, then its status code (module docstring)."""
    words = next((kind for pattern, kind in _TEXT_KINDS if pattern.search(text)), None)
    if words == "credits":
        return "credits"
    # Nothing left and turned away: the quota, whatever the words say — a
    # spent plan answering "Too many requests" is not asking to slow down.
    if remaining is not None and remaining <= 0 and code in (403, 429):
        return "credits"
    return words or voice.kind_for(code)


class ProviderError(IGABError):
    """One service call failed. `kind` is what the household can act on; the
    text is fit to store and show (no key, no address)."""

    def __init__(self, voice: Voice, kind: ErrorKind, site: str, code: int | None = None) -> None:
        self.kind = kind
        self.site = site
        self.code = code
        super().__init__(voice.message(kind, site, code))
