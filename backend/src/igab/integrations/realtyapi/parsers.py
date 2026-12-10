"""Each site's response, read into the same few shapes.

Pure functions over the decoded JSON — no HTTP, no database — so each one is
tested against a trimmed fixture of the real shape. The field names were read
off live responses (2026-12); RealtyAPI publishes none of them.

What is deliberately NOT read: the agents' and brokers' names on sale events
(Zillow's `buyerAgent`/`sellerAgent`, Realtor's `advertisers`), photos,
nearby homes, schools. The household's own house history does not need the
names of the people who sold it, and this data is stored.
"""

import re
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal, InvalidOperation
from operator import attrgetter
from typing import Any, Literal

# The wire base, not plain BaseModel: these shapes are served as they are
# (`api/v1/schemas/property_valuation.py`), and ApiModel is what sends money
# as a JSON number — one definition of each shape, not a served mirror.
from pydantic import computed_field

from igab.api.v1.schemas.base import ApiModel as BaseModel
from igab.domain.valuations import ValuePoint
from igab.integrations.realtyapi.client import RealtyAPIError

# ── what a reading is ────────────────────────────────────────────────────────


class PropertyFacts(BaseModel):
    beds: int | None = None
    baths: Decimal | None = None
    living_area_sqft: int | None = None
    lot_size: Decimal | None = None
    lot_units: str | None = None
    year_built: int | None = None
    home_type: str | None = None
    status: str | None = None
    last_sold_price: Decimal | None = None
    last_sold_on: date | None = None
    #: Only while the house is on the market — a sold house's old asking
    #: price is in the history, not here.
    list_price: Decimal | None = None
    tax_assessed_value: Decimal | None = None
    tax_rate_pct: Decimal | None = None
    hoa_monthly: Decimal | None = None


#: The sale events the chart marks. A price change or a rental listing is
#: history, kept in the Sale history tab, but not one of these.
EventKind = Literal["listed", "pending", "sold", "removed"]


def event_kind(event: str) -> EventKind | None:
    """Which kind of sale event a site's event name is, or None. The sites
    spell one event several ways — "Listed for sale", "Listed For Sale",
    "For Sale", "Listed"; "Listing removed", "ListingRemoved", "Off Market" —
    so the name is read with its case and spacing taken out. The last-sold
    fact and the chart's markers both read this."""
    e = re.sub(r"[^a-z]", "", event.lower())
    if e == "sold":
        return "sold"
    if e.startswith("pending") or e == "contingent":
        return "pending"
    if e in ("listingremoved", "offmarket", "removed"):
        return "removed"
    if "rent" in e:
        return None
    if e in ("listed", "relisted", "forsale", "listedforsale"):
        return "listed"
    return None


class PriceEvent(BaseModel):
    date: date
    event: str
    price: Decimal | None = None
    #: Where the site says the event came from (an MLS, "Public Record").
    source: str | None = None

    @computed_field
    @property
    def kind(self) -> EventKind | None:
        """Served, so the client marks what the server already decided;
        computed, so details stored before it existed carry it too."""
        return event_kind(self.event)


class TaxYear(BaseModel):
    year: int
    assessment: Decimal | None = None
    tax_paid: Decimal | None = None


class PropertyDetails(BaseModel):
    """One site's facts and history for a house. Stored per site on the
    profile (`PropertyProfile.details`) and merged for display by
    `merge_details`, so a site that fails one check keeps what it said
    last time instead of being overwritten by a poorer site's page."""

    facts: PropertyFacts = PropertyFacts()
    price_history: list[PriceEvent] = []
    tax_history: list[TaxYear] = []


def last_sale(details: PropertyDetails, today: date) -> date | None:
    """The day of the house's newest sale on or before `today` — taken as
    the day the household bought it, when they have not said. A sale dated
    after today is a site's error, not a purchase."""
    return max(
        (e.date for e in details.price_history if e.kind == "sold" and e.date <= today),
        default=None,
    )


#: How far the sale on record may sit from the Bought-on date a person typed
#: and still be their purchase: a closing date and the public record's date
#: are often days apart.
PAID_WITHIN_DAYS = 31


def price_paid(details: PropertyDetails, bought_on: date) -> Decimal | None:
    """The price of the sale nearest `bought_on`, within `PAID_WITHIN_DAYS` —
    what the household paid. None when no priced sale is that close."""
    sales = [
        e
        for e in details.price_history
        if e.kind == "sold" and e.price and abs((e.date - bought_on).days) <= PAID_WITHIN_DAYS
    ]
    if not sales:
        return None
    return min(sales, key=lambda e: abs((e.date - bought_on).days)).price


@dataclass
class ProviderReading:
    """What one site said in one check."""

    #: Today's figure per estimator.
    values: dict[str, Decimal] = field(default_factory=dict)
    rents: dict[str, Decimal] = field(default_factory=dict)
    #: Past figures, (kind, estimator, point) — Realtor sends five years with
    #: every page; Zillow's ten come from a separate call.
    history: list[tuple[str, str, ValuePoint]] = field(default_factory=list)
    details: PropertyDetails | None = None
    #: Ids that save a lookup next time (`zpid`, Redfin's two).
    ids: dict[str, str] = field(default_factory=dict)


#: The order sites are believed in when two give the same fact: Zillow's
#: page is the fullest, Realtor.com's next.
DETAIL_PRIORITY = ("zillow", "realtor", "redfin")


def merge_details(by_site: dict[str, PropertyDetails]) -> PropertyDetails:
    """One view of the house from every site's page: each fact from the
    first site (in `DETAIL_PRIORITY`) that has it; each history whole from
    the first site that has one — two sites' histories of one sale would
    list it twice."""
    order = [s for s in DETAIL_PRIORITY if s in by_site] + sorted(
        s for s in by_site if s not in DETAIL_PRIORITY
    )
    facts: dict[str, Any] = {}
    for site in order:
        for name, value in by_site[site].facts.model_dump().items():
            if facts.get(name) is None and value is not None:
                facts[name] = value
    price: list[PriceEvent] = next(
        (by_site[s].price_history for s in order if by_site[s].price_history), []
    )
    tax: list[TaxYear] = next((by_site[s].tax_history for s in order if by_site[s].tax_history), [])
    return PropertyDetails(
        facts=PropertyFacts(**facts),
        price_history=sorted(price, key=attrgetter("date"), reverse=True),
        tax_history=sorted(tax, key=attrgetter("year"), reverse=True),
    )


def stored_details(stored: dict | None) -> PropertyDetails:
    """A profile's stored pages (`PropertyProfile.details`, per site) read
    back as one view of the house."""
    return merge_details(
        {site: PropertyDetails.model_validate(d) for site, d in (stored or {}).items()}
    )


# ── small readers ────────────────────────────────────────────────────────────


def _money(raw: Any) -> Decimal | None:
    """A positive figure, or None. Through str() so a float like 4512900.01
    keeps the digits it was sent with."""
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = Decimal(str(raw))
    except InvalidOperation:
        return None
    return value if value.is_finite() and value > 0 else None


def _int(raw: Any) -> int | None:
    value = _money(raw)
    return int(value) if value is not None else None


def _day(raw: Any) -> date | None:
    if not isinstance(raw, str):
        return None
    try:
        return date.fromisoformat(raw[:10])
    except ValueError:
        return None


def _day_from_ms(raw: Any) -> date | None:
    if not isinstance(raw, int | float) or isinstance(raw, bool):
        return None
    return datetime.fromtimestamp(raw / 1000, tz=UTC).date()


def _text(raw: Any, limit: int = 80) -> str | None:
    return raw.strip()[:limit] or None if isinstance(raw, str) else None


def _dig(payload: Any, *path: str | int) -> Any:
    for step in path:
        if isinstance(step, int):
            if not isinstance(payload, list) or len(payload) <= step:
                return None
        elif not isinstance(payload, dict):
            return None
        payload = payload[step] if isinstance(step, int) else payload.get(step)
    return payload


#: Realtor.com renamed CoreLogic to Cotality; its feed still says corelogic.
_ESTIMATOR_ALIASES = {"corelogic": "cotality"}
_SLUG = re.compile(r"[^a-z0-9_]+")


def estimator_key(raw: Any) -> str | None:
    """A stable key for an estimator a site names, or None for nothing."""
    if not isinstance(raw, str):
        return None
    slug = _SLUG.sub("_", raw.strip().lower()).strip("_")[:30]
    return _ESTIMATOR_ALIASES.get(slug, slug) or None


_ON_MARKET = {"for_sale", "pending", "contingent", "coming_soon", "active"}


# ── Zillow ───────────────────────────────────────────────────────────────────


def parse_zillow_property(payload: dict[str, Any]) -> ProviderReading:
    home = payload.get("propertyDetails")
    if not isinstance(home, dict):
        raise RealtyAPIError("bad_response", "Zillow")
    reading = ProviderReading()
    zpid = home.get("zpid")
    if zpid is not None:
        reading.ids["zpid"] = str(zpid)
    if (value := _money(home.get("zestimate"))) is not None:
        reading.values["zillow"] = value
    if (rent := _money(home.get("rentZestimate"))) is not None:
        reading.rents["zillow"] = rent

    reso = home.get("resoFacts") if isinstance(home.get("resoFacts"), dict) else {}
    status = _text(home.get("homeStatus"), 30)
    facts = PropertyFacts(
        beds=_int(home.get("bedrooms")),
        baths=_money(home.get("bathrooms")),
        living_area_sqft=_int(home.get("livingArea")),
        lot_size=_money(home.get("lotAreaValue")),
        lot_units=_text(home.get("lotAreaUnits"), 20),
        year_built=_int(home.get("yearBuilt")),
        home_type=_text(home.get("homeType"), 30),
        status=status,
        last_sold_price=_money(home.get("lastSoldPrice")),
        list_price=(_money(home.get("price")) if (status or "").lower() in _ON_MARKET else None),
        tax_assessed_value=_money(reso.get("taxAssessedValue")),
        tax_rate_pct=_money(home.get("propertyTaxRate")),
        hoa_monthly=_money(home.get("monthlyHoaFee")),
    )
    events = [
        PriceEvent(
            date=day,
            event=_text(e.get("event"), 40) or "Event",
            price=_money(e.get("price")),
            source=_text(e.get("source")),
        )
        for e in home.get("priceHistory") or []
        if isinstance(e, dict) and (day := _day(e.get("date"))) is not None
    ]
    sold = next((e for e in events if e.kind == "sold"), None)
    if sold is not None:
        facts.last_sold_on = sold.date
    taxes = [
        TaxYear(year=day.year, assessment=_money(t.get("value")), tax_paid=_money(t.get("taxPaid")))
        for t in home.get("taxHistory") or []
        if isinstance(t, dict) and (day := _day_from_ms(t.get("time"))) is not None
    ]
    reading.details = PropertyDetails(facts=facts, price_history=events, tax_history=taxes)
    return reading


def parse_zillow_chart(payload: dict[str, Any]) -> list[ValuePoint]:
    """The house's own line from a ten-year chart (not the "Sale" markers
    Zillow draws beside it)."""
    series = _dig(payload, "DataPoints", "homeValueChartData")
    if not isinstance(series, list):
        raise RealtyAPIError("bad_response", "Zillow")
    own = next(
        (s for s in series if isinstance(s, dict) and s.get("name") == "This home"),
        None,
    )
    points: dict[date, ValuePoint] = {}
    for p in (own or {}).get("points") or []:
        day = _day_from_ms(_dig(p, "x"))
        value = _money(_dig(p, "y"))
        if day is not None and value is not None:
            points[day] = ValuePoint(day, value)
    return sorted(points.values())


# ── Redfin ───────────────────────────────────────────────────────────────────


def parse_redfin_lookup(payload: dict[str, Any]) -> tuple[str, str]:
    """Redfin's (property id, listing id) for a house — the avm needs both,
    and a house Redfin has never listed has no listing id to give."""
    above = _dig(payload, "details", "aboveTheFold")
    property_id = _dig(above, "homeViewFactsDTO", "propertyId") or _dig(
        above, "mainHouseInfo", "propertyId"
    )
    listing_id = _dig(above, "mainHouseInfo", "listingId")
    if property_id is None:
        raise RealtyAPIError("not_found", "Redfin")
    if listing_id is None:
        raise RealtyAPIError("not_found", "Redfin")
    return str(property_id), str(listing_id)


def parse_redfin_avm(payload: dict[str, Any]) -> ProviderReading:
    value = _money(_dig(payload, "data", "__root", "avmInfo", "predictedValue"))
    if value is None:
        raise RealtyAPIError("bad_response", "Redfin")
    return ProviderReading(values={"redfin": value})


# ── Realtor.com ──────────────────────────────────────────────────────────────


def parse_realtor(payload: dict[str, Any]) -> ProviderReading:
    detail = payload.get("detail")
    if not isinstance(detail, dict) or not detail:
        raise RealtyAPIError("bad_response", "Realtor.com")
    reading = ProviderReading()
    estimates = detail.get("estimates") if isinstance(detail.get("estimates"), dict) else {}
    for current in estimates.get("current_values") or []:
        key = estimator_key(_dig(current, "source", "type"))
        value = _money(_dig(current, "estimate"))
        if key and value is not None:
            reading.values[key] = value
    for series in estimates.get("historical_values") or []:
        key = estimator_key(_dig(series, "source", "type"))
        if not key:
            continue
        for point in _dig(series, "estimates") or []:
            day = _day(_dig(point, "date"))
            value = _money(_dig(point, "estimate"))
            if day is not None and value is not None:
                reading.history.append(("value", key, ValuePoint(day, value)))

    status = _text(detail.get("status"), 30)
    facts = PropertyFacts(
        status=status,
        last_sold_price=_money(detail.get("last_sold_price")),
        last_sold_on=_day(detail.get("last_sold_date")),
        list_price=(
            _money(detail.get("list_price")) if (status or "").lower() in _ON_MARKET else None
        ),
        hoa_monthly=_money(_dig(detail, "hoa_fee")),
    )
    events = [
        PriceEvent(
            date=day,
            event=_text(e.get("event_name"), 40) or "Event",
            price=_money(e.get("price")),
            source=_text(e.get("source_name")),
        )
        for e in detail.get("property_history") or []
        if isinstance(e, dict) and (day := _day(e.get("date"))) is not None
    ]
    taxes = [
        TaxYear(
            year=year,
            assessment=_money(_dig(t, "assessment", "total")),
            tax_paid=_money(t.get("tax")),
        )
        for t in detail.get("tax_history") or []
        if isinstance(t, dict) and isinstance(year := t.get("year"), int)
    ]
    reading.details = PropertyDetails(facts=facts, price_history=events, tax_history=taxes)
    return reading
