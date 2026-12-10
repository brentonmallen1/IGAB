"""CarAPI (carapi.dev): the two figures a car check reads, a VIN's decode,
and how their failures are told. Fixtures under tests/fixtures/carapi/ are hand-written to
the documented shapes; the figures are invented."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from igab.domain.vin import (
    VIN_MISTYPED,
    VIN_PROBLEM,
    VinRefused,
    check_digit,
    normalize_vin,
    read_vin,
)
from igab.integrations.carapi.client import VOICE as CARAPI
from igab.integrations.carapi.client import (
    Car,
    CarAPIClient,
    CarAPIError,
    Decoded,
    km,
    parse_decode,
    parse_ownership,
    parse_valuation,
    slug,
)
from igab.integrations.provider_errors import classify
from igab.integrations.realtyapi.client import VOICE as REALTYAPI

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "carapi"
CAR = Car(make="Toyota", model="Camry", year=2019, miles=42000)


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class TestMiles:
    @pytest.mark.parametrize(("miles", "kms"), [(0, 0), (1, 2), (42000, 67592), (100000, 160934)])
    def test_miles_are_sent_as_whole_kilometres(self, miles, kms):
        assert km(miles) == kms


class TestParse:
    def test_the_valuation(self):
        assert parse_valuation(_fixture("valuation")) == Decimal("21400")

    def test_the_cost_of_ownership_current_value(self):
        assert parse_ownership(_fixture("ownership")) == Decimal("19800")

    @pytest.mark.parametrize(
        "payload",
        [
            {"valuationPrice": 45393, "currency": "EUR"},  # another market's price
            {"valuationPrice": 0, "currency": "USD"},
            {"valuationPrice": "lots"},
            {},
            [],
        ],
    )
    def test_a_valuation_that_is_not_a_us_dollar_figure_is_refused(self, payload):
        with pytest.raises(CarAPIError) as caught:
            parse_valuation(payload)
        assert caught.value.kind == "bad_response"

    def test_an_ownership_in_euros_is_refused(self):
        payload = _fixture("ownership")
        payload["assumptions"]["currency"] = "EUR"
        with pytest.raises(CarAPIError):
            parse_ownership(payload)


class TestClassify:
    """One reading for both services; each says its own codes."""

    @pytest.mark.parametrize(
        ("code", "text", "remaining", "kind"),
        [
            (403, "Invalid or missing API token", None, "auth"),
            (
                404,
                "Vehicle valuation not found for the specified make, model, and year",
                5,
                "not_found",
            ),
            (429, "quota_exceeded API quota exceeded", 0, "credits"),
            (429, "", 0, "credits"),
            (503, "", 10, "unavailable"),
        ],
    )
    def test_carapi(self, code, text, remaining, kind):
        assert classify(CARAPI, code, text, remaining) == kind

    def test_a_403_means_something_else_to_each(self):
        assert classify(CARAPI, 403, "", 5) == "auth"
        assert classify(REALTYAPI, 403, "", 5) == "locked"

    def test_the_messages_name_the_service_and_its_settings(self):
        assert "Settings → Car values" in CARAPI.message("auth", "CarAPI")
        assert "CarAPI account" in CARAPI.message("credits", "CarAPI")
        assert "supported list" in CARAPI.message("not_found", "CarAPI")


class FakeCarAPI:
    def __init__(self, status: dict[str, int] | None = None, body: dict | None = None):
        self.status = status or {}
        self.body = body
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        name = (
            "vin_decode"
            if "/vin-decode/" in path
            else "valuation"
            if path.endswith("vehicle-valuation")
            else "ownership"
        )
        headers = {"X-RateLimit-Remaining": "41", "X-RateLimit-Reset": "2027-01-01T00:00:00.000Z"}
        code = self.status.get(name, 200)
        return httpx.Response(code, json=self.body or _fixture(name), headers=headers)


async def _ask(fake: FakeCarAPI, which: str = "valuation"):
    async with CarAPIClient("tok-secret", transport=httpx.MockTransport(fake.handler)) as c:
        figure = await (c.valuation(CAR) if which == "valuation" else c.ownership(CAR))
        return figure, c.allowance


class TestClient:
    async def test_the_valuation_asks_for_the_car_in_kilometres_in_the_us(self):
        fake = FakeCarAPI()
        figure, allowance = await _ask(fake)
        assert figure == Decimal("21400")
        params = fake.requests[0].url.params
        assert (params["make"], params["model"], params["year"]) == ("toyota", "camry", "2019")
        assert (params["country"], params["mileage"], params["token"]) == (
            "US",
            "67592",
            "tok-secret",
        )
        assert allowance.remaining == 41
        assert allowance.renews_at == datetime(2027, 1, 1, tzinfo=UTC)

    async def test_the_ownership_asks_in_dollars(self):
        fake = FakeCarAPI()
        figure, _ = await _ask(fake, "ownership")
        assert figure == Decimal("19800")
        assert fake.requests[0].url.params["currency"] == "USD"

    async def test_a_spent_allowance_reads_as_out_of_credits(self):
        fake = FakeCarAPI(status={"valuation": 429}, body=_fixture("quota_exceeded"))
        with pytest.raises(CarAPIError) as caught:
            await _ask(fake)
        assert caught.value.kind == "credits"

    async def test_an_error_never_carries_the_token(self):
        fake = FakeCarAPI(status={"valuation": 403}, body={"error": "Invalid or missing API token"})
        with pytest.raises(CarAPIError) as caught:
            await _ask(fake)
        assert "tok-secret" not in str(caught.value)
        assert caught.value.kind == "auth"


#: Invented, and plainly so: valid characters and a check digit that holds.
VIN = "1FAKECAR2TEST0001"


class TestVin:
    @pytest.mark.parametrize(
        "typed", [VIN, VIN.lower(), " 1FAK ECAR2T EST0001 ", "1fake-car2-test0001"]
    )
    def test_spaces_dashes_and_case_are_forgiven(self, typed):
        assert normalize_vin(typed) == VIN

    @pytest.mark.parametrize(
        "typed",
        [
            "",
            VIN[:-1],  # 16
            VIN + "1",  # 18
            "1FAKECAR2TEST0O01",  # O reads as 0 and is never used
            "1FAKECAR2TEST0I01",
            "1FAKECAR2TEST0Q01",
            "1FAKECAR2TEST000?",
        ],
    )
    def test_what_cannot_be_a_vin_is_refused(self, typed):
        assert normalize_vin(typed) is None

    @pytest.mark.parametrize(
        "vin, digit",
        [
            ("1HGCM82633A004352", "3"),  # the textbook example VIN
            (VIN, "2"),
            ("11111111111111111", "1"),
            ("1M8GDM9AXKP042788", "X"),  # a remainder of 10 reads X
        ],
    )
    def test_the_check_digit(self, vin, digit):
        assert check_digit(vin) == digit

    def test_read_vin_forgives_case_and_separators(self):
        assert read_vin(" 1fake-car2 test0001 ") == VIN

    def test_one_mistyped_character_is_caught_by_the_check_digit(self):
        mistyped = VIN[:12] + "8" + VIN[13:]  # well formed, so only the digit can tell
        assert normalize_vin(mistyped) == mistyped
        with pytest.raises(VinRefused, match="check digit") as caught:
            read_vin(mistyped)
        assert str(caught.value) == VIN_MISTYPED

    def test_what_cannot_be_a_vin_says_so_before_the_check_digit(self):
        with pytest.raises(VinRefused) as caught:
            read_vin("1FAKECAR2TEST0O01")
        assert str(caught.value) == VIN_PROBLEM


class TestSlug:
    @pytest.mark.parametrize(
        ("typed", "sent"),
        [("3 Series", "3-series"), (" Mercedes-Benz ", "mercedes-benz"), ("Camry", "camry")],
    )
    def test_names_are_sent_as_the_supported_list_spells_them(self, typed, sent):
        assert slug(typed) == sent


class TestDecode:
    def test_the_car_its_model_year_fuel_and_facts(self):
        decoded = parse_decode(_fixture("vin_decode"))
        assert decoded == Decoded(
            make="Toyota",
            model="Camry",
            year=2019,
            fuel="petrol",
            engine_kw=151,
            transmission="automatic",
            body="sedan",
            made_in="United States",
        )
        assert decoded.details() == {
            "engine_kw": 151,
            "transmission": "automatic",
            "body": "sedan",
            "made_in": "United States",
        }

    def test_no_registration_date_is_no_year(self):
        payload = _fixture("vin_decode")
        payload["specifications"]["registrationDate"] = None
        assert parse_decode(payload).year is None

    def test_coded_facts_read_as_words(self):
        # A live decode gave the drivetrain as a code.
        payload = _fixture("vin_decode")
        payload["specifications"]["drivetrain"] = "ALL_WHEEL_DRIVE"
        payload["specifications"]["bodyStyle"] = "SUV"
        decoded = parse_decode(payload)
        assert (decoded.drivetrain, decoded.body) == ("all wheel drive", "SUV")

    def test_power_in_another_unit_is_not_read_as_kilowatts(self):
        payload = _fixture("vin_decode")
        payload["specifications"]["enginePowerUnit"] = "hp"
        assert parse_decode(payload).engine_kw is None

    @pytest.mark.parametrize("spec", [{"make": None, "model": "Camry"}, {"make": "Toyota"}])
    def test_a_decode_without_make_and_model_names_no_car(self, spec):
        with pytest.raises(CarAPIError) as caught:
            parse_decode({"specifications": spec})
        assert caught.value.kind == "not_found"
        assert "could not decode this VIN" in str(caught.value)

    async def test_the_vin_goes_in_the_path_and_the_token_in_the_query(self):
        fake = FakeCarAPI()
        async with CarAPIClient("tok-secret", transport=httpx.MockTransport(fake.handler)) as c:
            decoded = await c.decode(VIN)
        assert decoded.model == "Camry"
        assert fake.requests[0].url.path == f"/v1/vin-decode/{VIN}"
        assert dict(fake.requests[0].url.params) == {"token": "tok-secret"}

    @pytest.mark.parametrize("code", [400, 404])
    async def test_a_vin_carapi_cannot_read_says_so(self, code):
        fake = FakeCarAPI(status={"vin_decode": code}, body={"error": "VIN not found"})
        async with CarAPIClient("tok-secret", transport=httpx.MockTransport(fake.handler)) as c:
            with pytest.raises(CarAPIError) as caught:
                await c.decode(VIN)
        assert caught.value.kind == "not_found"
        assert "give the year, make and model instead" in str(caught.value)
        assert VIN not in str(caught.value)


class TestFuel:
    """A live probe (2026-12-10): fuel refines a US valuation; engine power
    narrows it to a 404, billed. So fuel is sent and power never is."""

    async def _params(self, which: str, fuel: str | None):
        fake = FakeCarAPI()
        car = Car(make="Toyota", model="Camry", year=2019, miles=42000, fuel=fuel)
        async with CarAPIClient("tok", transport=httpx.MockTransport(fake.handler)) as c:
            await (c.valuation(car) if which == "valuation" else c.ownership(car))
        return fake.requests[0].url.params

    @pytest.mark.parametrize("which", ["valuation", "ownership"])
    async def test_a_decoded_fuel_is_sent_and_power_never(self, which):
        params = await self._params(which, "petrol")
        assert params["fuel"] == "petrol"
        assert "kw" not in params

    @pytest.mark.parametrize(
        ("which", "fuel"), [("valuation", "phev"), ("ownership", "hydrogen"), ("valuation", None)]
    )
    async def test_a_fuel_the_endpoint_does_not_take_is_left_out(self, which, fuel):
        assert "fuel" not in await self._params(which, fuel)
