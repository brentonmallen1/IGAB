"""A car's value read from CarAPI: settings, the car's description, Check
now, the scheduled run, and undo.

CarAPI is a `MockTransport` serving the hand-written fixtures under
tests/fixtures/carapi/ (invented figures). A check reads two:

    valuation 21,400 · market value (cost of ownership) 19,800

    → best case 21,400, recorded and counted in net worth
    → range 19,800 – 21,400, served for the band under the line
"""

import json
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from sqlalchemy import func, select

from igab.config import settings as app_settings
from igab.db.models import (
    AssetValuation,
    AssetValueSnapshot,
    ChangeLog,
    VehicleProfile,
    VehicleValuationSettings,
)
from igab.integrations.carapi.client import CarAPIClient
from igab.repositories.asset_repo import AssetRepository
from igab.services import vehicle_valuations as vv
from igab.tasks.vehicle_valuations import run_vehicle_valuations

from .factories import create_budget, create_user
from .test_price_watch import _factory

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "carapi"
TODAY = date(2026, 12, 10)
BEST = Decimal("21400")
LOW = Decimal("19800")
CAR = {"make": "Toyota", "model": "Camry", "year": 2019, "odometer_miles": 42000}


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class FakeCarAPI:
    """CarAPI by path: a fixture, or a status to fail with. Counts each
    call, as each is billed."""

    def __init__(self) -> None:
        self.calls: Counter[str] = Counter()
        self.fail: dict[str, tuple[int, dict]] = {}
        self.remaining = 60
        self.requests: list[httpx.Request] = []
        #: An answer in place of the fixture, by endpoint.
        self.payloads: dict[str, dict] = {}

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        name = (
            "vin_decode"
            if "/vin-decode/" in path
            else "valuation"
            if path.endswith("vehicle-valuation")
            else "ownership"
        )
        self.calls[name] += 1
        self.requests.append(request)
        self.remaining -= 1
        headers = {
            "X-RateLimit-Remaining": str(self.remaining),
            "X-RateLimit-Reset": "2027-01-01T00:00:00.000Z",
        }
        if name in self.fail:
            code, body = self.fail[name]
            return httpx.Response(code, json=body, headers=headers)
        return httpx.Response(200, json=self.payloads.get(name) or _fixture(name), headers=headers)

    @property
    def total(self) -> int:
        return sum(self.calls.values())


@pytest.fixture
def carapi(monkeypatch):
    fake = FakeCarAPI()
    transport = httpx.MockTransport(fake.handler)
    monkeypatch.setattr(
        vv,
        "CarAPIClient",
        lambda key, transport_=None, **kw: CarAPIClient(key, transport=transport),
    )
    monkeypatch.setattr(app_settings, "CAR_API_KEY", "env-key")
    return fake


async def _car(db_session, budget, asset_type="vehicle"):
    asset = await AssetRepository(db_session).create(
        budget_id=budget.id, name="Cedar Wagon", asset_type=asset_type
    )
    await db_session.flush()
    return asset


async def _setup(api_client, db_session, **car):
    budget = await create_budget(db_session, api_client.test_user)
    asset = await _car(db_session, budget)
    r = await api_client.put(f"/api/v1/{budget.id}/assets/{asset.id}/vehicle", json={**CAR, **car})
    assert r.status_code == 200, r.text
    return budget, asset


async def _check(api_client, budget, asset, today=TODAY):
    return await api_client.post(
        f"/api/v1/{budget.id}/assets/{asset.id}/vehicle/check",
        json={"client_today": today.isoformat()},
    )


async def _register(db_session, asset):
    rows = await db_session.execute(
        select(AssetValueSnapshot.date, AssetValueSnapshot.value, AssetValueSnapshot.source)
        .where(AssetValueSnapshot.asset_id == asset.id)
        .order_by(AssetValueSnapshot.date)
    )
    return [tuple(r) for r in rows]


async def _logged(db_session, budget):
    return await db_session.scalar(
        select(func.count()).select_from(ChangeLog).where(ChangeLog.budget_id == budget.id)
    )


class TestSettings:
    async def test_defaults(self, api_client, db_session, monkeypatch):
        monkeypatch.setattr(app_settings, "CAR_API_KEY", "")
        budget = await create_budget(db_session, api_client.test_user)
        body = (await api_client.get(f"/api/v1/{budget.id}/vehicle-valuations/settings")).json()
        assert body["key_source"] == "none"
        assert body["cadence"] == "monthly"
        assert (body["check_cost"], body["cars"], body["monthly_cost"]) == (2, 0, 0)
        assert body["supported_list_url"].startswith("https://docs.carapi.dev/")

    async def test_the_cost_counts_tracked_cars(self, api_client, db_session, carapi):
        budget, _ = await _setup(api_client, db_session)
        r = await api_client.put(
            f"/api/v1/{budget.id}/vehicle-valuations/settings", json={"cadence": "weekly"}
        )
        body = r.json()
        assert (body["cars"], body["monthly_cost"]) == (1, 9)  # 2 × 52/12, rounded up

    async def test_a_budget_key_is_stored_encrypted_and_never_served(
        self, api_client, db_session, monkeypatch
    ):
        from cryptography.fernet import Fernet

        monkeypatch.setattr(
            app_settings, "SIMPLEFIN_ENCRYPTION_KEY", Fernet.generate_key().decode()
        )
        budget = await create_budget(db_session, api_client.test_user)
        url = f"/api/v1/{budget.id}/vehicle-valuations/settings/key"
        r = await api_client.put(url, json={"api_key": "car-secret-key"})
        assert r.status_code == 200, r.text
        assert r.json()["key_source"] == "budget"
        assert "car-secret-key" not in r.text
        row = await vv.get_settings(db_session, budget.id)
        assert vv.api_key(row) == "car-secret-key"
        assert await _logged(db_session, budget) == 0


class TestDescribe:
    async def test_only_a_vehicle_can_be_described(self, api_client, db_session, carapi):
        budget = await create_budget(db_session, api_client.test_user)
        house = await _car(db_session, budget, asset_type="property")
        r = await api_client.put(f"/api/v1/{budget.id}/assets/{house.id}/vehicle", json=CAR)
        assert r.status_code == 422

    async def test_a_model_year_not_yet_made_is_refused(self, api_client, db_session, carapi):
        budget = await create_budget(db_session, api_client.test_user)
        asset = await _car(db_session, budget)
        r = await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/vehicle", json={**CAR, "year": 2099}
        )
        assert r.status_code == 422

    async def test_describing_reads_nothing_and_undoes(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        assert carapi.total == 0
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.status_code == 200, r.text
        assert (
            await db_session.scalar(
                select(VehicleProfile).where(VehicleProfile.asset_id == asset.id)
            )
            is None
        )


class TestCheckNow:
    async def test_the_best_case_is_recorded_and_the_range_served(
        self, api_client, db_session, carapi
    ):
        budget, asset = await _setup(api_client, db_session)
        r = await _check(api_client, budget, asset)
        assert r.status_code == 200, r.text
        body = r.json()
        assert Decimal(str(body["recorded_value"])) == BEST
        assert [(Decimal(str(p["low"])), Decimal(str(p["high"]))) for p in body["range"]] == [
            (LOW, BEST)
        ]
        assert sorted(s["estimator"] for s in body["series"]) == [
            "carapi_ownership",
            "carapi_valuation",
        ]
        assert await _register(db_session, asset) == [(TODAY, BEST, "estimate")]
        assert body["profile"]["next_check_on"] == "2027-01-10"
        settings = (await api_client.get(f"/api/v1/{budget.id}/vehicle-valuations/settings")).json()
        assert settings["credits_remaining"] == 58

    async def test_one_figure_failing_keeps_the_other(self, api_client, db_session, carapi):
        carapi.fail["ownership"] = (503, {})
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert body["landed"] == ["carapi_valuation"]
        assert "did not answer" in body["failed"]
        assert Decimal(str(body["recorded_value"])) == BEST

    async def test_an_unknown_car_says_so_and_stops_being_checked(
        self, api_client, db_session, carapi
    ):
        """Each 404 is billed: checking it again tomorrow would spend the
        same two credits on the same answer."""
        carapi.fail["valuation"] = (404, {"error": "Vehicle valuation not found"})
        carapi.fail["ownership"] = (404, {"error": "not found"})
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert body["recorded_value"] is None
        error = body["profile"]["last_error"]
        assert "does not list a 2019 Toyota Camry" in error and "supported list" in error
        assert body["profile"]["enabled"] is False
        run = await run_vehicle_valuations(TODAY, session_factory=_factory(db_session))
        assert run.checked == [] and carapi.total == 2
        # Saving the car again (with names from the list) turns checks back on.
        r = await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/vehicle", json={**CAR, "enabled": True}
        )
        assert r.json()["profile"]["enabled"] is True

    async def test_one_figure_not_found_keeps_the_car_checked(self, api_client, db_session, carapi):
        carapi.fail["valuation"] = (404, {"error": "Vehicle valuation not found"})
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert body["profile"]["enabled"] is True

    async def test_names_are_sent_hyphenated(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session, make="Land Rover", model="Range Rover")
        await _check(api_client, budget, asset)
        params = carapi.requests[0].url.params
        assert (params["make"], params["model"]) == ("land-rover", "range-rover")

    async def test_a_spent_allowance_stops_at_the_first_call(self, api_client, db_session, carapi):
        carapi.fail["valuation"] = (429, _fixture("quota_exceeded"))
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert carapi.total == 1
        assert "used all its credits" in body["failed"]

    async def test_too_few_credits_is_refused_before_any_request(
        self, api_client, db_session, carapi
    ):
        budget, asset = await _setup(api_client, db_session)
        row = await vv.get_settings(db_session, budget.id)
        row.credits_remaining = 1
        row.credits_seen_at = datetime.now(UTC)
        row.credits_renew_at = datetime.now(UTC) + timedelta(days=10)
        await db_session.flush()
        r = await _check(api_client, budget, asset)
        assert r.status_code == 409
        assert "needs 2 CarAPI credits" in r.json()["detail"]
        assert carapi.total == 0

    async def test_after_the_renewal_it_asks_again(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        row = await vv.get_settings(db_session, budget.id)
        row.credits_remaining = 0
        row.credits_seen_at = datetime.now(UTC) - timedelta(days=3)
        row.credits_renew_at = datetime.now(UTC) - timedelta(hours=1)
        await db_session.flush()
        assert (await _check(api_client, budget, asset)).status_code == 200
        assert carapi.total == 2

    async def test_no_key_is_refused(self, api_client, db_session, carapi, monkeypatch):
        monkeypatch.setattr(app_settings, "CAR_API_KEY", "")
        budget, asset = await _setup(api_client, db_session)
        r = await _check(api_client, budget, asset)
        assert r.status_code == 409 and "No CarAPI key" in r.json()["detail"]

    async def test_a_value_typed_today_is_not_overwritten(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        await api_client.post(
            f"/api/v1/{budget.id}/assets/{asset.id}/values",
            json={"value": 20000, "client_today": TODAY.isoformat()},
        )
        body = (await _check(api_client, budget, asset)).json()
        assert body["recorded_value"] is None
        assert "by hand" in body["register_note"]
        assert await _register(db_session, asset) == [(TODAY, Decimal("20000"), "manual")]

    async def test_undo_takes_back_the_point_not_the_readings(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.json()["entity_type"] == "asset_value"
        assert await _register(db_session, asset) == []
        assert await db_session.scalar(
            select(func.count())
            .select_from(AssetValuation)
            .where(AssetValuation.asset_id == asset.id)
        )

    async def test_the_best_case_reaches_net_worth(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        nw = (
            await api_client.get(
                f"/api/v1/{budget.id}/reports/net-worth",
                params={"months": 1, "client_today": TODAY.isoformat()},
            )
        ).json()
        assert Decimal(str(nw["asset_value_total"])) == BEST


async def _tracked(db_session, cadence="monthly", **profile):
    user = await create_user(db_session)
    budget = await create_budget(db_session, user)
    asset = await _car(db_session, budget)
    db_session.add(VehicleValuationSettings(budget_id=budget.id, cadence=cadence))
    row = VehicleProfile(asset_id=asset.id, make="Toyota", model="Camry", year=2019, **profile)
    db_session.add(row)
    await db_session.flush()
    return budget, asset, row


class TestScheduledRun:
    async def test_a_due_car_is_read_and_recorded_unlogged(self, db_session, carapi):
        budget, asset, profile = await _tracked(db_session)
        run = await run_vehicle_valuations(TODAY, session_factory=_factory(db_session))
        assert run.checked == [profile.id]
        assert await _register(db_session, asset) == [(TODAY, BEST, "estimate")]
        assert await _logged(db_session, budget) == 0

    @pytest.mark.parametrize(
        ("cadence", "profile"),
        [
            ("off", {}),
            ("monthly", {"enabled": False}),
            ("monthly", {"next_check_on": TODAY + timedelta(days=1)}),
        ],
    )
    async def test_cars_not_due_are_left_alone(self, db_session, carapi, cadence, profile):
        await _tracked(db_session, cadence=cadence, **profile)
        run = await run_vehicle_valuations(TODAY, session_factory=_factory(db_session))
        assert run.checked == [] and carapi.total == 0

    async def test_an_asset_that_is_no_longer_a_vehicle_is_not_read(self, db_session, carapi):
        _, asset, _ = await _tracked(db_session)
        asset.asset_type = "other"
        await db_session.flush()
        run = await run_vehicle_valuations(TODAY, session_factory=_factory(db_session))
        assert run.checked == [] and carapi.total == 0

    async def test_a_refused_car_moves_on(self, db_session, carapi, monkeypatch):
        monkeypatch.setattr(app_settings, "CAR_API_KEY", "")
        _, _, profile = await _tracked(db_session)
        run = await run_vehicle_valuations(TODAY, session_factory=_factory(db_session))
        assert run.refused == [profile.id]
        await db_session.refresh(profile)
        assert profile.next_check_on == date(2027, 1, 10)
        assert "No CarAPI key" in profile.last_error


#: Invented: valid characters, no one's car (tests/fixtures/carapi/vin_decode.json).
VIN = "1FAKECAR2TEST0001"


async def _describe(api_client, budget, asset, **body):
    return await api_client.put(f"/api/v1/{budget.id}/assets/{asset.id}/vehicle", json=body)


class TestDescribeByVin:
    async def _car(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        return budget, await _car(db_session, budget)

    async def test_a_vin_is_decoded_once_into_the_car(self, api_client, db_session, carapi):
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(
            api_client, budget, asset, vin=" 1fakecar2test0001 ", odometer_miles=42000
        )
        assert r.status_code == 200, r.text
        profile = r.json()["profile"]
        assert (profile["vin"], profile["make"], profile["model"], profile["year"]) == (
            VIN,
            "Toyota",
            "Camry",
            2019,
        )
        assert profile["fuel"] == "petrol"
        assert profile["decoded"]["engine_kw"] == 151
        assert profile["decoded"]["body"] == "sedan"
        assert carapi.calls == Counter({"vin_decode": 1})
        # Typed in lower case with spaces; CarAPI is sent the capitals.
        assert carapi.requests[0].url.path.endswith(f"/vin-decode/{VIN}")
        settings = (await api_client.get(f"/api/v1/{budget.id}/vehicle-valuations/settings")).json()
        assert settings["credits_remaining"] == 59

    async def test_a_vin_already_saved_is_not_decoded_again(self, api_client, db_session, carapi):
        budget, asset = await self._car(api_client, db_session)
        await _describe(api_client, budget, asset, vin=VIN)
        r = await _describe(api_client, budget, asset, vin=VIN, odometer_miles=43000)
        assert r.json()["profile"]["odometer_miles"] == 43000
        assert r.json()["profile"]["decoded"]["engine_kw"] == 151
        assert carapi.calls["vin_decode"] == 1

    async def test_the_typed_names_are_ignored_beside_a_vin(self, api_client, db_session, carapi):
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(
            api_client, budget, asset, vin=VIN, make="Honda", model="Civic", year=2010
        )
        assert (r.json()["profile"]["make"], r.json()["profile"]["year"]) == ("Toyota", 2019)

    async def test_naming_it_by_year_make_and_model_drops_the_decode(
        self, api_client, db_session, carapi
    ):
        budget, asset = await self._car(api_client, db_session)
        await _describe(api_client, budget, asset, vin=VIN)
        r = await _describe(api_client, budget, asset, **CAR)
        profile = r.json()["profile"]
        assert (profile["vin"], profile["fuel"], profile["decoded"]) == (None, None, None)

    @pytest.mark.parametrize("vin", ["1FAKECAR2TEST0O01", "SHORT", "1FAKECAR2TEST0001X"])
    async def test_what_cannot_be_a_vin_is_refused_before_any_request(
        self, api_client, db_session, carapi, vin
    ):
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=vin)
        assert r.status_code == 422
        assert "17 letters and digits" in r.json()["detail"]
        assert carapi.total == 0

    async def test_a_mistyped_vin_is_caught_by_its_check_digit_before_any_request(
        self, api_client, db_session, carapi
    ):
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin="1FAKECAR5TEST0001")
        assert r.status_code == 422
        assert "check digit" in r.json()["detail"]
        assert carapi.total == 0

    async def test_neither_a_vin_nor_the_three_names_is_refused(
        self, api_client, db_session, carapi
    ):
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, make="Toyota", model="Camry")
        assert r.status_code == 422
        assert carapi.total == 0

    async def test_a_vin_carapi_cannot_decode_saves_nothing(self, api_client, db_session, carapi):
        carapi.fail["vin_decode"] = (404, {"error": "VIN not found"})
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 422
        assert "could not decode this VIN" in r.json()["detail"]
        assert VIN not in r.json()["detail"]
        assert (
            await db_session.scalar(
                select(VehicleProfile).where(VehicleProfile.asset_id == asset.id)
            )
            is None
        )

    async def test_a_decode_with_no_model_year_asks_for_the_names(
        self, api_client, db_session, carapi
    ):
        payload = _fixture("vin_decode")
        payload["specifications"]["registrationDate"] = None
        carapi.payloads["vin_decode"] = payload
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 422 and "model year" in r.json()["detail"]

    async def test_a_failed_decode_still_keeps_the_credits_it_reported(
        self, api_client, db_session, carapi
    ):
        """The request is refused, but the balance CarAPI reported is kept —
        or the next pre-check works from a stale one."""
        carapi.fail["vin_decode"] = (404, {"error": "VIN not found"})
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 422
        settings = (await api_client.get(f"/api/v1/{budget.id}/vehicle-valuations/settings")).json()
        assert settings["credits_remaining"] == 59

    async def test_too_few_credits_refuses_the_decode_before_any_request(
        self, api_client, db_session, carapi
    ):
        budget, asset = await self._car(api_client, db_session)
        row = await vv.ensure_settings(db_session, budget.id)
        row.credits_remaining = 0
        row.credits_seen_at = datetime.now(UTC)
        row.credits_renew_at = datetime.now(UTC) + timedelta(days=10)
        await db_session.flush()
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 409
        assert carapi.total == 0

    async def test_a_decoded_year_before_carapis_first_is_refused(
        self, api_client, db_session, carapi
    ):
        payload = _fixture("vin_decode")
        payload["specifications"]["registrationDate"] = "1987-01-01"
        carapi.payloads["vin_decode"] = payload
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 422 and "from 1990" in r.json()["detail"]

    async def test_no_key_refuses_the_decode(self, api_client, db_session, carapi, monkeypatch):
        monkeypatch.setattr(app_settings, "CAR_API_KEY", "")
        budget, asset = await self._car(api_client, db_session)
        r = await _describe(api_client, budget, asset, vin=VIN)
        assert r.status_code == 409 and "No CarAPI key" in r.json()["detail"]
        assert carapi.total == 0

    async def test_a_check_asks_with_the_decoded_fuel_never_the_power(
        self, api_client, db_session, carapi
    ):
        budget, asset = await self._car(api_client, db_session)
        await _describe(api_client, budget, asset, vin=VIN, odometer_miles=42000)
        assert (await _check(api_client, budget, asset)).status_code == 200
        for request in carapi.requests[1:]:
            assert request.url.params["fuel"] == "petrol"
            assert "kw" not in request.url.params
            assert request.url.params["model"] == "camry"

    async def test_undo_puts_back_the_car_the_vin_replaced(self, api_client, db_session, carapi):
        budget, asset = await _setup(api_client, db_session)
        await _describe(api_client, budget, asset, vin=VIN)
        r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert r.status_code == 200, r.text
        body = (await api_client.get(f"/api/v1/{budget.id}/assets/{asset.id}/vehicle")).json()
        profile = body["profile"]
        assert (profile["vin"], profile["fuel"], profile["decoded"]) == (None, None, None)
        assert (profile["make"], profile["model"]) == ("Toyota", "Camry")
        assert carapi.calls["vin_decode"] == 1
