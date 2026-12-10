"""RealtyAPI: reading each site's response, telling a failure from a
success, and what a check costs.

Fixtures under tests/fixtures/realtyapi/ are hand-written in the real shapes
(read off live responses, 2026-12) with invented houses and figures.
"""

import json
from datetime import date
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from igab.integrations.realtyapi.client import (
    RealtyAPIClient,
    RealtyAPIError,
    failure_in_body,
)
from igab.integrations.realtyapi.parsers import (
    PriceEvent,
    PropertyDetails,
    PropertyFacts,
    TaxYear,
    estimator_key,
    event_kind,
    last_sale,
    merge_details,
    parse_realtor,
    parse_redfin_avm,
    parse_redfin_lookup,
    parse_zillow_chart,
    parse_zillow_property,
    price_paid,
)
from igab.integrations.realtyapi.providers import (
    PROVIDER_KEYS,
    PROVIDERS,
    check_cost,
    monthly_cost,
)

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "realtyapi"


def load(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class TestZillow:
    def test_the_zestimate_rent_and_id(self):
        reading = parse_zillow_property(load("zillow_property"))
        assert reading.values == {"zillow": Decimal("512300")}
        assert reading.rents == {"zillow": Decimal("2650")}
        assert reading.ids == {"zpid": "1000001"}

    def test_facts(self):
        facts = parse_zillow_property(load("zillow_property")).details.facts
        assert facts.beds == 3
        assert facts.baths == Decimal("2.5")
        assert facts.living_area_sqft == 1840
        assert (facts.lot_size, facts.lot_units) == (Decimal("0.21"), "Acres")
        assert facts.year_built == 1987
        assert facts.last_sold_price == Decimal("498000")
        # The newest "Sold" event dates the last sale.
        assert facts.last_sold_on == date(2025, 2, 25)
        assert facts.tax_assessed_value == Decimal("451000")

    def test_a_sold_house_has_no_list_price(self):
        """Zillow's `price` on a sold house is the sale, not an asking price."""
        assert parse_zillow_property(load("zillow_property")).details.facts.list_price is None
        payload = load("zillow_property")
        payload["propertyDetails"]["homeStatus"] = "FOR_SALE"
        payload["propertyDetails"]["price"] = 529000
        facts = parse_zillow_property(payload).details.facts
        assert facts.list_price == Decimal("529000")

    def test_history_without_the_agents_names(self):
        """The sale events carry the buyer's and seller's agents; none of it
        is kept — this is stored, and it names people."""
        details = parse_zillow_property(load("zillow_property")).details
        assert [(e.date, e.event, e.price) for e in details.price_history] == [
            (date(2025, 2, 25), "Sold", Decimal("498000")),
            (date(2024, 10, 28), "Listed for sale", Decimal("515000")),
            (date(2018, 5, 18), "Sold", Decimal("402000")),
        ]
        dumped = json.dumps(details.model_dump(mode="json"))
        assert "Sam Rivera" not in dumped and "Jane Doe" not in dumped

    def test_tax_history_by_year(self):
        taxes = parse_zillow_property(load("zillow_property")).details.tax_history
        assert [(t.year, t.assessment, t.tax_paid) for t in taxes] == [
            (2025, Decimal("451000"), Decimal("5210.4")),
            (2024, Decimal("438000"), Decimal("5080.1")),
        ]

    def test_no_zestimate_is_no_figure_not_zero(self):
        payload = load("zillow_property")
        payload["propertyDetails"]["zestimate"] = None
        payload["propertyDetails"]["rentZestimate"] = 0
        reading = parse_zillow_property(payload)
        assert reading.values == {} and reading.rents == {}

    def test_an_unrecognised_page_is_a_bad_response(self):
        with pytest.raises(RealtyAPIError) as caught:
            parse_zillow_property({"message": "200: Success"})
        assert caught.value.kind == "bad_response"

    def test_the_chart_reads_the_house_not_the_sale_markers(self):
        points = parse_zillow_chart(load("zillow_chart"))
        assert [(p.date, p.value) for p in points] == [
            (date(2026, 10, 1), Decimal("505000")),
            (date(2026, 11, 1), Decimal("509000")),
            (date(2026, 12, 1), Decimal("512300")),
        ]


class TestRedfin:
    def test_the_two_ids(self):
        assert parse_redfin_lookup(load("redfin_lookup")) == ("3000003", "2000002")

    def test_a_house_redfin_never_listed_is_not_found(self):
        payload = load("redfin_lookup")
        del payload["details"]["aboveTheFold"]["mainHouseInfo"]["listingId"]
        with pytest.raises(RealtyAPIError) as caught:
            parse_redfin_lookup(payload)
        assert caught.value.kind == "not_found"

    def test_the_estimate_keeps_its_cents(self):
        assert parse_redfin_avm(load("redfin_avm")).values == {"redfin": Decimal("503900.01")}

    def test_no_estimate_is_a_bad_response(self):
        with pytest.raises(RealtyAPIError):
            parse_redfin_avm({"status": "success", "data": {"__root": {"avmInfo": {}}}})


class TestRealtor:
    def test_three_estimators_with_cotality_named_as_it_is_now(self):
        reading = parse_realtor(load("realtor_property"))
        assert reading.values == {
            "quantarium": Decimal("499000"),
            "cotality": Decimal("400000"),
            "collateral": Decimal("506000"),
        }

    def test_its_history_arrives_with_the_page(self):
        history = parse_realtor(load("realtor_property")).history
        assert sorted((e, p.date, p.value) for _, e, p in history) == [
            ("cotality", date(2026, 11, 9), Decimal("400000")),
            ("quantarium", date(2026, 11, 2), Decimal("495000")),
            ("quantarium", date(2026, 12, 2), Decimal("499000")),
        ]
        assert {kind for kind, _, _ in history} == {"value"}

    def test_a_sold_house_has_no_list_price_and_no_advertisers(self):
        details = parse_realtor(load("realtor_property")).details
        assert details.facts.list_price is None
        assert details.facts.last_sold_on == date(2025, 2, 25)
        assert "Jane Doe" not in json.dumps(details.model_dump(mode="json"))

    def test_tax_history(self):
        assert parse_realtor(load("realtor_property")).details.tax_history == [
            TaxYear(year=2025, assessment=Decimal("451000"), tax_paid=Decimal("5210"))
        ]

    @pytest.mark.parametrize(
        ("raw", "key"),
        [
            ("corelogic", "cotality"),
            ("Quantarium", "quantarium"),
            ("Some New Model!", "some_new_model"),
            ("", None),
            (None, None),
        ],
    )
    def test_estimator_keys(self, raw, key):
        assert estimator_key(raw) == key


class TestMergeDetails:
    def test_each_fact_from_the_first_site_that_has_it(self):
        zillow = PropertyDetails(facts=PropertyFacts(beds=3, last_sold_price=Decimal("498000")))
        realtor = PropertyDetails(
            facts=PropertyFacts(beds=4, hoa_monthly=Decimal("40"), last_sold_price=None)
        )
        merged = merge_details({"realtor": realtor, "zillow": zillow})
        assert merged.facts.beds == 3  # Zillow first, whatever the dict order
        assert merged.facts.hoa_monthly == Decimal("40")  # only Realtor.com has it

    def test_a_history_comes_whole_from_one_site(self):
        """Two sites' histories of one sale would list it twice."""
        zillow = PropertyDetails(price_history=[PriceEvent(date=date(2025, 2, 25), event="Sold")])
        realtor = PropertyDetails(
            price_history=[
                PriceEvent(date=date(2025, 2, 25), event="Sold"),
                PriceEvent(date=date(2024, 10, 28), event="Listed"),
            ],
            tax_history=[TaxYear(year=2024), TaxYear(year=2025)],
        )
        merged = merge_details({"zillow": zillow, "realtor": realtor})
        assert len(merged.price_history) == 1
        # Zillow has no taxes, so Realtor.com's come through, newest first.
        assert [t.year for t in merged.tax_history] == [2025, 2024]


class TestFailureInBody:
    @pytest.mark.parametrize(
        ("payload", "code"),
        [
            ({"message": "200: Success"}, None),
            ({"message": "Success"}, None),
            ({"status": "success", "message": "AVM fetched successfully"}, None),
            # Each failure below was answered with HTTP 200 — and billed.
            ({"message": "404: address required", "detail": {}}, 404),
            ({"message": "400: bad input: address is required"}, 400),
            ({"error": "Invalid API key"}, 400),
            ({"status": "failed", "message": "no property"}, 400),
            (["not", "an", "object"], 0),
        ],
    )
    def test_reads_the_three_spellings(self, payload, code):
        assert failure_in_body(payload) == code


def _client_for(handler) -> RealtyAPIClient:
    return RealtyAPIClient("test-key", transport=httpx.MockTransport(handler))


class TestClient:
    async def test_sends_the_key_and_keeps_the_balance(self):
        seen = {}

        def handler(request: httpx.Request) -> httpx.Response:
            seen["key"] = request.headers.get("x-realtyapi-key")
            seen["host"] = request.url.host
            seen["address"] = request.url.params.get("address")
            return httpx.Response(
                200,
                json=load("realtor_property"),
                headers={"x-credits-limit": "250", "x-credits-remaining": "237"},
            )

        async with _client_for(handler) as client:
            await client.realtor_property("41 Harborstone Lane")
        assert seen == {
            "key": "test-key",
            "host": "realtor.realtyapi.io",
            "address": "41 Harborstone Lane",
        }
        assert (client.credits.limit, client.credits.remaining) == (250, 237)

    async def test_a_failure_inside_a_200_raises_and_still_counts_credits(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"message": "404: address required", "detail": {}},
                headers={"x-credits-remaining": "236"},
            )

        async with _client_for(handler) as client:
            with pytest.raises(RealtyAPIError) as caught:
                await client.realtor_property("41 Harborstone Lane")
        assert caught.value.kind == "not_found"
        assert client.credits.remaining == 236

    @pytest.mark.parametrize(
        ("status", "kind"),
        [(401, "auth"), (403, "locked"), (402, "credits"), (429, "rate"), (503, "unavailable")],
    )
    async def test_status_codes(self, status, kind):
        async with _client_for(lambda r: httpx.Response(status, json={})) as client:
            with pytest.raises(RealtyAPIError) as caught:
                await client.zillow_property("41 Harborstone Lane")
        assert caught.value.kind == kind
        assert caught.value.site == "Zillow"

    @pytest.mark.parametrize(
        ("status", "body", "remaining", "kind"),
        [
            # As the docs give them (docs/status-codes, the OpenAPI spec).
            (402, {}, None, "credits"),
            (429, {"error": "Rate limit exceeded", "retryAfter": 60}, "40", "rate"),
            (401, {"error": "Invalid API key"}, None, "auth"),
            (403, {"error": "Access denied to this endpoint"}, "40", "locked"),
            # A spent quota under another code would have read "unlock Zillow"
            # or "slow down".
            (403, {"message": "You have exceeded the MONTHLY quota for Requests"}, None, "credits"),
            (429, {"error": "Too many requests"}, "0", "credits"),
            (403, {}, "0", "credits"),
            # Inside a 200, as RealtyAPI's other errors arrive.
            (200, {"message": "429: You have exceeded the monthly quota"}, None, "credits"),
            (200, {"error": "No credits remaining on the API key"}, None, "credits"),
            (200, {"error": "Invalid API key"}, None, "auth"),
            # A balance of 0 does not turn a real miss into a credits error:
            # the last credit was spent on this very answer.
            (200, {"message": "404: address required"}, "0", "not_found"),
        ],
    )
    async def test_the_kind_is_read_from_the_words_then_the_balance_then_the_code(
        self, status, body, remaining, kind
    ):
        headers = {"x-credits-remaining": remaining} if remaining is not None else {}
        handler = lambda r: httpx.Response(status, json=body, headers=headers)  # noqa: E731
        async with _client_for(handler) as client:
            with pytest.raises(RealtyAPIError) as caught:
                await client.zillow_property("41 Harborstone Lane")
        assert caught.value.kind == kind

    async def test_every_message_reads_as_a_sentence(self):
        """No "(no status)", no raw codes standing alone, no site wording."""
        for kind in ("auth", "locked", "credits", "rate", "not_found", "unavailable", "failed"):
            text = str(RealtyAPIError(kind, "Zillow"))
            assert text.endswith(".") and "no status" not in text and "{" not in text
        assert str(RealtyAPIError("failed", "Zillow", 418)) == (
            "Zillow could not be read (error 418). The next check will try again."
        )
        credits = str(RealtyAPIError("credits", "Zillow"))
        assert "used all its credits" in credits and "renew" in credits

    async def test_an_error_never_names_the_address_or_key(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200, json={"message": "404: no house at 41 Harborstone Lane for test-key"}
            )

        async with _client_for(handler) as client:
            with pytest.raises(RealtyAPIError) as caught:
                await client.zillow_property("41 Harborstone Lane")
        assert "Harborstone" not in str(caught.value)
        assert "test-key" not in str(caught.value)

    async def test_a_network_failure_is_unavailable(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("down", request=request)

        async with _client_for(handler) as client:
            with pytest.raises(RealtyAPIError) as caught:
                await client.redfin_avm("1", "2")
        assert caught.value.kind == "unavailable"


class TestCosts:
    def test_one_credit_per_site_per_check(self):
        assert check_cost(PROVIDER_KEYS) == 3
        assert check_cost(["zillow"]) == 1
        assert check_cost([]) == 0
        assert check_cost(["homes"]) == 0  # not a site this reads

    @pytest.mark.parametrize(
        ("cadence", "houses", "credits"),
        [
            ("monthly", 1, 3),
            ("weekly", 1, 13),  # 3 × 52/12 = 13.0
            ("weekly", 2, 26),
            ("daily", 1, 92),  # 3 × 365/12 = 91.25, rounded up
            ("off", 3, 0),
        ],
    )
    def test_a_month_at_each_cadence(self, cadence, houses, credits):
        assert monthly_cost(PROVIDER_KEYS, cadence, houses) == credits

    def test_every_provider_names_its_estimators(self):
        assert {e for p in PROVIDERS.values() for e in p.estimators} == {
            "zillow",
            "redfin",
            "quantarium",
            "cotality",
            "collateral",
        }


class TestEventKind:
    """The spellings the three sites were seen to use. The client marks the
    chart from the served kind, so this is the only reading of them."""

    @pytest.mark.parametrize(
        ("event", "kind"),
        [
            ("Listed for sale", "listed"),
            ("Listed For Sale", "listed"),
            ("For Sale", "listed"),
            ("Listed", "listed"),
            ("Relisted", "listed"),
            ("Pending sale", "pending"),
            ("Pending", "pending"),
            ("Contingent", "pending"),
            ("Sold", "sold"),
            ("Listing removed", "removed"),
            ("ListingRemoved", "removed"),
            ("Off Market", "removed"),
        ],
    )
    def test_a_sale_event(self, event, kind):
        assert event_kind(event) == kind

    @pytest.mark.parametrize(
        "event", ["Price change", "PriceChange", "Price Changed", "Listed For Rent", "Event"]
    )
    def test_history_that_is_not_a_marker(self, event):
        assert event_kind(event) is None

    def test_the_kind_is_served_and_survives_a_stored_row_without_it(self):
        stored = {"date": "2026-03-01", "event": "Listed for sale", "price": "520000"}
        event = PriceEvent.model_validate(stored)
        assert event.model_dump(mode="json")["kind"] == "listed"


class TestLastSale:
    """The purchase date a tracked house is given when nobody said one."""

    def details(self, *events: tuple[str, str]) -> PropertyDetails:
        return PropertyDetails(
            price_history=[PriceEvent(date=date.fromisoformat(d), event=e) for d, e in events]
        )

    def test_the_newest_sale(self):
        d = self.details(
            ("2025-02-25", "Sold"), ("2024-10-28", "Listed for sale"), ("2018-05-18", "Sold")
        )
        assert last_sale(d, date(2026, 12, 9)) == date(2025, 2, 25)

    def test_a_listing_after_the_sale_is_not_a_sale(self):
        d = self.details(("2026-06-01", "Listed for sale"), ("2025-02-25", "Sold"))
        assert last_sale(d, date(2026, 12, 9)) == date(2025, 2, 25)

    def test_a_sale_dated_after_today_is_ignored(self):
        d = self.details(("2027-01-15", "Sold"), ("2025-02-25", "Sold"))
        assert last_sale(d, date(2026, 12, 9)) == date(2025, 2, 25)

    def test_no_sale_is_no_date(self):
        assert last_sale(self.details(("2024-10-28", "Listed")), date(2026, 12, 9)) is None


class TestPricePaid:
    """What the household paid: the priced sale nearest the Bought-on date."""

    def details(self, *events: tuple[str, str, int | None]) -> PropertyDetails:
        return PropertyDetails(
            price_history=[
                PriceEvent(date=date.fromisoformat(d), event=e, price=p) for d, e, p in events
            ]
        )

    def test_the_sale_on_the_day(self):
        d = self.details(("2025-02-25", "Sold", 498000), ("2018-05-18", "Sold", 402000))
        assert price_paid(d, date(2025, 2, 25)) == Decimal("498000")

    def test_a_closing_date_a_few_days_off_the_record(self):
        d = self.details(("2025-02-25", "Sold", 498000))
        assert price_paid(d, date(2025, 3, 3)) == Decimal("498000")

    def test_a_sale_over_a_month_away_is_someone_elses(self):
        d = self.details(("2018-05-18", "Sold", 402000))
        assert price_paid(d, date(2025, 2, 25)) is None

    def test_an_asking_price_is_not_a_price_paid(self):
        d = self.details(("2025-02-20", "Listed for sale", 515000))
        assert price_paid(d, date(2025, 2, 25)) is None

    def test_a_sale_with_no_price_says_nothing(self):
        assert price_paid(self.details(("2025-02-25", "Sold", None)), date(2025, 2, 25)) is None
