"""CarAPI (carapi.dev): the two figures a car check reads, and how its
failures are told. Fixtures under tests/fixtures/carapi/ are hand-written to
the documented shapes; the figures are invented."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from igab.integrations.carapi.client import VOICE as CARAPI
from igab.integrations.carapi.client import (
    Car,
    CarAPIClient,
    CarAPIError,
    km,
    parse_ownership,
    parse_valuation,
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
        name = "valuation" if request.url.path.endswith("vehicle-valuation") else "ownership"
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
