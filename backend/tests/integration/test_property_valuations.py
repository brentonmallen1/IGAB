"""A house's value read from RealtyAPI: settings, address, Check now, the
scheduled run, and undo.

The sites are a `MockTransport` serving the hand-written fixtures under
tests/fixtures/realtyapi/ (invented house, invented figures). On those, a
first check reads five estimators:

    Zestimate 512,300 · Redfin 503,900.01 · Quantarium 499,000
    Cotality 400,000 · Collateral 506,000

    → median 503,900.01 (the default, and what is recorded)
    → mean   484,240.00 (2,421,200.01 / 5 = 484,240.002, to the cent)

Cotality's low figure is the median's reason: it pulls the mean 20k under
the other four.
"""

import json
from collections import Counter
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import func, select

from igab.config import settings as app_settings
from igab.db.models import (
    AssetValuation,
    AssetValueSnapshot,
    ChangeLog,
    PropertyProfile,
    PropertyValuationSettings,
)
from igab.integrations.realtyapi.client import RealtyAPIClient
from igab.repositories.asset_repo import AssetRepository
from igab.services import property_valuations as pv
from igab.tasks.property_valuations import run_property_valuations
from igab.utils.clock import today_server_local

from .factories import create_budget, create_user
from .test_price_watch import _factory

FIXTURES = Path(__file__).resolve().parent.parent / "fixtures" / "realtyapi"
TODAY = date(2026, 12, 9)
MEDIAN = Decimal("503900.01")
MEAN = Decimal("484240.00")
ADDRESS = "41 Harborstone Lane, Springfield"


def _fixture(name: str) -> dict:
    return json.loads((FIXTURES / f"{name}.json").read_text())


class FakeSites:
    """RealtyAPI by (host, path): a fixture, or a status to fail with.
    Counts each call, as each is billed."""

    ROUTES = {
        ("zillow", "/pro/byaddress"): "zillow_property",
        ("zillow", "/graph_charts"): "zillow_chart",
        ("redfin", "/detailsbyaddress"): "redfin_lookup",
        ("redfin", "/avm"): "redfin_avm",
        ("realtor", "/details/byaddress"): "realtor_property",
    }

    def __init__(self) -> None:
        self.calls: Counter[tuple[str, str]] = Counter()
        self.fail: dict[str, int] = {}
        self.remaining = 237

    def handler(self, request: httpx.Request) -> httpx.Response:
        site = request.url.host.split(".")[0]
        key = (site, request.url.path)
        self.calls[key] += 1
        self.remaining -= 1
        headers = {"x-credits-limit": "250", "x-credits-remaining": str(self.remaining)}
        if site in self.fail:
            return httpx.Response(self.fail[site], json={"error": "no"}, headers=headers)
        return httpx.Response(200, json=_fixture(self.ROUTES[key]), headers=headers)

    @property
    def total(self) -> int:
        return sum(self.calls.values())


@pytest.fixture
def sites(monkeypatch):
    fake = FakeSites()
    transport = httpx.MockTransport(fake.handler)
    monkeypatch.setattr(
        pv,
        "RealtyAPIClient",
        lambda key, transport_=None, **kw: RealtyAPIClient(key, transport=transport),
    )
    monkeypatch.setattr(app_settings, "REALTY_API_KEY", "env-key")
    return fake


@pytest.fixture
def fernet_key(monkeypatch):
    monkeypatch.setattr(app_settings, "SIMPLEFIN_ENCRYPTION_KEY", Fernet.generate_key().decode())


async def _house(db_session, budget, asset_type="property"):
    asset = await AssetRepository(db_session).create(
        budget_id=budget.id, name="Harborstone House", asset_type=asset_type
    )
    await db_session.flush()
    return asset


async def _setup(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    asset = await _house(db_session, budget)
    r = await api_client.put(
        f"/api/v1/{budget.id}/assets/{asset.id}/property", json={"address": ADDRESS}
    )
    assert r.status_code == 200, r.text
    return budget, asset


async def _check(api_client, budget, asset, today=TODAY):
    return await api_client.post(
        f"/api/v1/{budget.id}/assets/{asset.id}/property/check",
        json={"client_today": today.isoformat()},
    )


async def _register(db_session, asset):
    rows = await db_session.execute(
        select(AssetValueSnapshot.date, AssetValueSnapshot.value, AssetValueSnapshot.source)
        .where(AssetValueSnapshot.asset_id == asset.id)
        .order_by(AssetValueSnapshot.date)
    )
    return [tuple(r) for r in rows]


async def _undo(api_client, budget):
    r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
    assert r.status_code == 200, r.text
    return r.json()


# ── settings ─────────────────────────────────────────────────────────────────


class TestSettings:
    async def test_defaults_before_anything_is_saved(self, api_client, db_session, monkeypatch):
        monkeypatch.setattr(app_settings, "REALTY_API_KEY", "")
        budget = await create_budget(db_session, api_client.test_user)
        body = (await api_client.get(f"/api/v1/{budget.id}/property-valuations/settings")).json()
        assert body["key_source"] == "none"
        assert body["cadence"] == "monthly"
        assert body["providers"] == ["zillow", "redfin", "realtor"]
        assert body["blend"] == "median"
        assert (body["check_cost"], body["houses"], body["monthly_cost"]) == (3, 0, 0)
        assert body["estimator_labels"]["cotality"] == "Cotality"
        assert [p["key"] for p in body["catalog"]] == ["zillow", "redfin", "realtor"]

    async def test_the_environment_key_is_the_fallback(self, api_client, db_session, monkeypatch):
        monkeypatch.setattr(app_settings, "REALTY_API_KEY", "env-key")
        budget = await create_budget(db_session, api_client.test_user)
        body = (await api_client.get(f"/api/v1/{budget.id}/property-valuations/settings")).json()
        assert body["key_source"] == "environment"

    async def test_a_budget_key_is_stored_encrypted_and_never_served(
        self, api_client, db_session, fernet_key
    ):
        budget = await create_budget(db_session, api_client.test_user)
        url = f"/api/v1/{budget.id}/property-valuations/settings/key"
        r = await api_client.put(url, json={"api_key": "budget-secret-key"})
        assert r.status_code == 200, r.text
        assert r.json()["key_source"] == "budget"
        assert "budget-secret-key" not in r.text
        stored = await db_session.scalar(
            select(PropertyValuationSettings.api_key_encrypted).where(
                PropertyValuationSettings.budget_id == budget.id
            )
        )
        assert stored and "budget-secret-key" not in stored
        row = await pv.get_settings(db_session, budget.id)
        assert pv.api_key(row) == "budget-secret-key"
        # Never in the change log: a credential.
        logged = await db_session.scalar(
            select(func.count()).select_from(ChangeLog).where(ChangeLog.budget_id == budget.id)
        )
        assert logged == 0

        r = await api_client.delete(url)
        assert r.json()["key_source"] in ("none", "environment")

    async def test_no_encryption_key_refuses_to_store_one(
        self, api_client, db_session, monkeypatch
    ):
        monkeypatch.setattr(app_settings, "SIMPLEFIN_ENCRYPTION_KEY", "")
        budget = await create_budget(db_session, api_client.test_user)
        r = await api_client.put(
            f"/api/v1/{budget.id}/property-valuations/settings/key",
            json={"api_key": "budget-secret-key"},
        )
        assert r.status_code == 409
        assert "SIMPLEFIN_ENCRYPTION_KEY" in r.json()["detail"]

    async def test_cadence_sites_and_blend_are_undoable(self, api_client, db_session, sites):
        budget = await create_budget(db_session, api_client.test_user)
        url = f"/api/v1/{budget.id}/property-valuations/settings"
        r = await api_client.put(
            url, json={"cadence": "weekly", "providers": ["zillow"], "blend": "mean"}
        )
        got = r.json()
        assert (got["cadence"], got["providers"], got["blend"], got["check_cost"]) == (
            "weekly",
            ["zillow"],
            "mean",
            1,
        )
        undone = await _undo(api_client, budget)
        assert undone["entity_type"] == "property_settings"
        body = (await api_client.get(url)).json()
        assert (body["cadence"], body["providers"], body["blend"]) == (
            "monthly",
            ["zillow", "redfin", "realtor"],
            "median",
        )

    async def test_an_unknown_blend_is_refused(self, api_client, db_session, sites):
        budget = await create_budget(db_session, api_client.test_user)
        r = await api_client.put(
            f"/api/v1/{budget.id}/property-valuations/settings", json={"blend": "mode"}
        )
        assert r.status_code == 422

    async def test_the_monthly_cost_counts_tracked_houses(self, api_client, db_session, sites):
        budget, _ = await _setup(api_client, db_session)
        url = f"/api/v1/{budget.id}/property-valuations/settings"
        await api_client.put(url, json={"cadence": "weekly"})
        body = (await api_client.get(url)).json()
        assert (body["houses"], body["monthly_cost"]) == (1, 13)

    async def test_a_profile_on_an_asset_that_is_no_longer_a_property_is_not_counted(
        self, api_client, db_session, sites
    ):
        """The cost estimate and the scheduled run share one predicate; the
        estimate used to count a house the run would never read."""
        budget, asset = await _setup(api_client, db_session)
        asset.asset_type = "vehicle"
        await db_session.flush()
        url = f"/api/v1/{budget.id}/property-valuations/settings"
        await api_client.put(url, json={"cadence": "weekly"})
        assert (await api_client.get(url)).json()["houses"] == 0

    async def test_a_new_cadence_starts_again_from_tomorrow(self, api_client, db_session, sites):
        """Monthly to daily must not wait out the month already scheduled."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset, today=today_server_local())
        profile = await db_session.scalar(
            select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
        )
        assert profile.next_check_on > today_server_local() + timedelta(days=20)
        url = f"/api/v1/{budget.id}/property-valuations/settings"
        await api_client.put(url, json={"cadence": "daily"})
        await db_session.refresh(profile)
        assert profile.next_check_on == today_server_local() + timedelta(days=1)


# ── a house ──────────────────────────────────────────────────────────────────


class TestAddress:
    async def test_only_a_property_can_be_tracked(self, api_client, db_session, sites):
        budget = await create_budget(db_session, api_client.test_user)
        car = await _house(db_session, budget, asset_type="vehicle")
        r = await api_client.put(
            f"/api/v1/{budget.id}/assets/{car.id}/property", json={"address": ADDRESS}
        )
        assert r.status_code == 422

    async def test_saving_an_address_reads_nothing(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        assert sites.total == 0
        body = (await api_client.get(f"/api/v1/{budget.id}/assets/{asset.id}/property")).json()
        assert body["profile"]["address"] == ADDRESS
        assert body["profile"]["enabled"] is True
        assert body["series"] == [] and body["details"] is None
        assert body["blends"] == {"median": [], "mean": []}

    async def test_the_first_address_undoes_away(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("property_profile", "create")
        body = (await api_client.get(f"/api/v1/{budget.id}/assets/{asset.id}/property")).json()
        assert body["profile"] is None

    async def test_a_new_address_forgets_the_old_houses_ids(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        assert (await _check(api_client, budget, asset)).status_code == 200
        profile = await db_session.scalar(
            select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
        )
        assert profile.zpid == "1000001" and profile.redfin_listing_id == "2000002"

        await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/property",
            json={"address": "7 Cascade Point Road, Springfield"},
        )
        await db_session.refresh(profile)
        assert (profile.zpid, profile.redfin_property_id, profile.backfilled_at) == (
            None,
            None,
            None,
        )
        # The readings stay: they were what the asset was worth then.
        assert await db_session.scalar(
            select(func.count())
            .select_from(AssetValuation)
            .where(AssetValuation.asset_id == asset.id)
        )

    async def test_undoing_a_new_address_puts_back_the_old_houses_ids(
        self, api_client, db_session, sites
    ):
        """Otherwise the old house came back with no Details tab and paid its
        one-time lookups again."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        await _undo(api_client, budget)  # the register point Check now wrote
        await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/property",
            json={"address": "7 Cascade Point Road, Springfield"},
        )
        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("property_profile", "update")
        profile = await db_session.scalar(
            select(PropertyProfile).where(PropertyProfile.asset_id == asset.id)
        )
        await db_session.refresh(profile)
        assert profile.address == ADDRESS
        assert (profile.zpid, profile.redfin_listing_id) == ("1000001", "2000002")
        assert profile.backfilled_at is not None and profile.details
        sites.calls.clear()
        await _check(api_client, budget, asset, today=TODAY + timedelta(days=7))
        assert sites.total == 3

    @pytest.mark.parametrize("address", ["12 B", "1   2     ", "    "])
    async def test_a_fragment_is_not_an_address(self, api_client, db_session, sites, address):
        """Counted after the spacing is tidied, so padding cannot pass it."""
        budget = await create_budget(db_session, api_client.test_user)
        asset = await _house(db_session, budget)
        r = await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/property", json={"address": address}
        )
        assert r.status_code == 422
        assert r.json()["detail"].startswith("Give the whole address")

    async def test_whitespace_in_the_address_is_tidied(self, api_client, db_session, sites):
        budget = await create_budget(db_session, api_client.test_user)
        asset = await _house(db_session, budget)
        r = await api_client.put(
            f"/api/v1/{budget.id}/assets/{asset.id}/property",
            json={"address": "  41  Harborstone   Lane "},
        )
        assert r.json()["profile"]["address"] == "41 Harborstone Lane"


# ── Check now ────────────────────────────────────────────────────────────────


class TestCheckNow:
    async def test_the_first_check_reads_every_site_and_backfills(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        r = await _check(api_client, budget, asset)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["landed"] == ["zillow", "redfin", "realtor"] and body["failed"] == {}
        # Zillow's page and two ten-year charts, Redfin's lookup and avm,
        # Realtor.com's page.
        assert sites.total == 6
        assert sites.calls[("zillow", "/graph_charts")] == 2
        values = {s["estimator"] for s in body["series"] if s["kind"] == "value"}
        assert values == {"zillow", "redfin", "quantarium", "cotality", "collateral"}
        rents = [s for s in body["series"] if s["kind"] == "rent"]
        assert [s["estimator"] for s in rents] == ["zillow"]
        zillow = next(
            s for s in body["series"] if s["estimator"] == "zillow" and s["kind"] == "value"
        )
        # Three backfilled months plus today's reading.
        assert [p["date"] for p in zillow["points"]] == [
            "2026-10-01",
            "2026-11-01",
            "2026-12-01",
            "2026-12-09",
        ]
        assert Decimal(str(body["recorded_value"])) == MEDIAN
        assert body["blend"] == "median"
        assert Decimal(str(body["blends"]["median"][-1]["value"])) == MEDIAN
        assert Decimal(str(body["blends"]["mean"][-1]["value"])) == MEAN
        assert body["details"]["facts"]["year_built"] == 1987
        assert body["profile"]["backfilled_at"] is not None
        assert body["profile"]["next_check_on"] == "2027-01-09"  # monthly

    async def test_the_estimate_reaches_the_register_and_the_backfill_does_not(
        self, api_client, db_session, sites
    ):
        """Ten years on the chart; one point in the register. The history
        reaches net worth by being read (`TestNetWorthHistory`), never by
        being written here."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        assert await _register(db_session, asset) == [(TODAY, MEDIAN, "estimate")]
        await db_session.refresh(asset)
        assert (asset.manual_value, asset.value_as_of) == (MEDIAN, TODAY)

    async def test_a_budget_that_chose_the_mean_records_the_mean(
        self, api_client, db_session, sites
    ):
        """Both lines are served either way; the choice decides only which
        one reaches the register."""
        budget, asset = await _setup(api_client, db_session)
        await api_client.put(
            f"/api/v1/{budget.id}/property-valuations/settings", json={"blend": "mean"}
        )
        body = (await _check(api_client, budget, asset)).json()
        assert body["blend"] == "mean"
        assert Decimal(str(body["recorded_value"])) == MEAN
        assert Decimal(str(body["blends"]["median"][-1]["value"])) == MEDIAN
        assert await _register(db_session, asset) == [(TODAY, MEAN, "estimate")]

    async def test_the_balance_is_kept(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        body = (await api_client.get(f"/api/v1/{budget.id}/property-valuations/settings")).json()
        assert (body["credits_limit"], body["credits_remaining"]) == (250, 231)
        assert body["credits_seen_at"] is not None

    async def test_a_second_check_pays_for_no_lookups(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        sites.calls.clear()
        await _check(api_client, budget, asset, today=TODAY + timedelta(days=7))
        assert sites.total == 3
        assert sites.calls[("redfin", "/detailsbyaddress")] == 0
        assert sites.calls[("zillow", "/graph_charts")] == 0

    async def test_undo_takes_back_the_register_point_not_the_readings(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        undone = await _undo(api_client, budget)
        assert undone["entity_type"] == "asset_value"
        assert await _register(db_session, asset) == []
        await db_session.refresh(asset)
        assert (asset.manual_value, asset.value_as_of) == (None, None)
        assert await db_session.scalar(
            select(func.count())
            .select_from(AssetValuation)
            .where(AssetValuation.asset_id == asset.id)
        )

    async def test_a_value_typed_today_is_not_overwritten(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        r = await api_client.post(
            f"/api/v1/{budget.id}/assets/{asset.id}/values",
            json={"value": 530000, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 201, r.text
        body = (await _check(api_client, budget, asset)).json()
        assert body["recorded_value"] is None
        assert "by hand" in body["register_note"]
        assert await _register(db_session, asset) == [(TODAY, Decimal("530000.0000"), "manual")]

    async def test_a_corrected_estimate_is_typed_and_kept(self, api_client, db_session, sites):
        """Fixing today's estimate with the register's pencil makes it a
        typed value, so a second check that day does not write over it."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        point = await db_session.scalar(
            select(AssetValueSnapshot.id).where(AssetValueSnapshot.asset_id == asset.id)
        )
        r = await api_client.patch(
            f"/api/v1/{budget.id}/assets/{asset.id}/values/{point}", json={"value": 520000}
        )
        assert r.status_code == 200, r.text
        body = (await _check(api_client, budget, asset)).json()
        assert body["recorded_value"] is None and "by hand" in body["register_note"]
        assert await _register(db_session, asset) == [(TODAY, Decimal("520000.0000"), "manual")]

    async def test_undoing_a_correction_makes_it_an_estimate_again(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        point = await db_session.scalar(
            select(AssetValueSnapshot.id).where(AssetValueSnapshot.asset_id == asset.id)
        )
        await api_client.patch(
            f"/api/v1/{budget.id}/assets/{asset.id}/values/{point}", json={"value": 520000}
        )
        await _undo(api_client, budget)
        assert await _register(db_session, asset) == [(TODAY, MEDIAN, "estimate")]

    async def test_an_estimate_from_yesterday_is_replaced_by_todays(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset, today=TODAY - timedelta(days=1))
        await _check(api_client, budget, asset)
        assert [row[0] for row in await _register(db_session, asset)] == [
            TODAY - timedelta(days=1),
            TODAY,
        ]

    async def test_a_site_the_key_cannot_use_says_so_on_its_own(
        self, api_client, db_session, sites
    ):
        """Zillow has to be unlocked on a RealtyAPI account; until it is, the
        other sites still land and the house still gets an estimate."""
        sites.fail["zillow"] = 403
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert body["landed"] == ["redfin", "realtor"]
        assert "Unlock" in body["failed"]["zillow"]
        status = body["profile"]["provider_status"]
        assert status["zillow"]["ok"] is False and status["realtor"]["ok"] is True
        assert body["profile"]["last_error"] is None
        # Zillow's history is still owed: the next check tries it again.
        assert body["profile"]["backfilled_at"] is None
        # Four left: the median is the middle pair, (499,000 + 503,900.01) / 2
        # = 501,450.005, half-even to .00.
        assert Decimal(str(body["recorded_value"])) == Decimal("501450.00")
        assert Decimal(str(body["blends"]["mean"][-1]["value"])) == Decimal("477225.00")

    async def test_nothing_landing_is_the_houses_error_and_records_nothing(
        self, api_client, db_session, sites
    ):
        sites.fail.update({"zillow": 503, "redfin": 503, "realtor": 503})
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert body["landed"] == []
        assert "did not answer" in body["profile"]["last_error"]
        assert body["recorded_value"] is None
        assert await _register(db_session, asset) == []

    async def test_a_check_where_nothing_landed_records_no_older_reading(
        self, api_client, db_session, sites
    ):
        """Yesterday's readings are still inside the blend's window, but a
        check that read nothing must not record them as today's value."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset, today=TODAY - timedelta(days=1))
        sites.fail.update({"zillow": 503, "redfin": 503, "realtor": 503})
        body = (await _check(api_client, budget, asset)).json()
        assert body["recorded_value"] is None
        assert [row[0] for row in await _register(db_session, asset)] == [TODAY - timedelta(days=1)]

    async def test_zillows_history_waits_for_zillow_to_be_chosen(
        self, api_client, db_session, sites
    ):
        """A house first checked without Zillow is still owed its ten years
        once Zillow is chosen."""
        budget, asset = await _setup(api_client, db_session)
        url = f"/api/v1/{budget.id}/property-valuations/settings"
        await api_client.put(url, json={"providers": ["redfin", "realtor"]})
        body = (await _check(api_client, budget, asset)).json()
        assert body["profile"]["backfilled_at"] is None
        assert sites.calls[("zillow", "/graph_charts")] == 0
        await api_client.put(url, json={"providers": ["zillow", "redfin", "realtor"]})
        body = (await _check(api_client, budget, asset, today=TODAY + timedelta(days=7))).json()
        assert sites.calls[("zillow", "/graph_charts")] == 2
        assert body["profile"]["backfilled_at"] is not None
        # Redfin's ids were found the first time and not looked up again.
        assert sites.calls[("redfin", "/detailsbyaddress")] == 1

    async def test_no_credits_stops_the_check_at_the_first_site(
        self, api_client, db_session, sites
    ):
        """Every site would answer the same, and each asking may be billed."""
        sites.fail["zillow"] = 402
        budget, asset = await _setup(api_client, db_session)
        body = (await _check(api_client, budget, asset)).json()
        assert sites.total == 1
        assert body["landed"] == [] and set(body["failed"]) == {"zillow", "redfin", "realtor"}
        assert "used all its credits" in body["profile"]["last_error"]
        status = body["profile"]["provider_status"]
        assert all(not s["ok"] and "credits" in s["error"] for s in status.values())
        assert body["recorded_value"] is None

    async def test_no_key_is_refused_before_any_request(
        self, api_client, db_session, sites, monkeypatch
    ):
        monkeypatch.setattr(app_settings, "REALTY_API_KEY", "")
        budget, asset = await _setup(api_client, db_session)
        r = await _check(api_client, budget, asset)
        assert r.status_code == 409
        assert "No RealtyAPI key" in r.json()["detail"]
        assert sites.total == 0

    async def test_too_few_credits_is_refused_before_any_request(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        row = await pv.ensure_settings(db_session, budget.id)
        row.credits_remaining = 2
        row.credits_seen_at = datetime.now(UTC) - timedelta(days=1)
        await db_session.flush()
        r = await _check(api_client, budget, asset)
        assert r.status_code == 409
        assert "needs 6" in r.json()["detail"]  # 3 a check + 3 to link
        assert sites.total == 0

    async def test_a_low_balance_read_long_ago_is_asked_again(self, api_client, db_session, sites):
        """The balance renews; a week-old shortfall may be over, and asking
        is the only way to find out."""
        budget, asset = await _setup(api_client, db_session)
        row = await pv.ensure_settings(db_session, budget.id)
        row.credits_remaining = 2
        row.credits_seen_at = datetime.now(UTC) - timedelta(days=8)
        await db_session.flush()
        assert (await _check(api_client, budget, asset)).status_code == 200
        assert sites.total == 6

    async def test_no_address_is_refused(self, api_client, db_session, sites):
        budget = await create_budget(db_session, api_client.test_user)
        asset = await _house(db_session, budget)
        assert (await _check(api_client, budget, asset)).status_code == 409

    async def test_another_budgets_house_is_not_found(self, api_client, db_session, sites):
        _, asset = await _setup(api_client, db_session)
        other = await create_budget(db_session, api_client.test_user, name="Other")
        r = await api_client.get(f"/api/v1/{other.id}/assets/{asset.id}/property")
        assert r.status_code == 404


# ── the scheduled run ────────────────────────────────────────────────────────


async def _tracked(db_session, cadence="monthly", **profile):
    user = await create_user(db_session)
    budget = await create_budget(db_session, user)
    asset = await _house(db_session, budget)
    db_session.add(
        PropertyValuationSettings(
            budget_id=budget.id, cadence=cadence, providers=["zillow", "redfin", "realtor"]
        )
    )
    row = PropertyProfile(asset_id=asset.id, address=ADDRESS, **profile)
    db_session.add(row)
    await db_session.flush()
    return budget, asset, row


async def _run(db_session, today=TODAY):
    return await run_property_valuations(today, session_factory=_factory(db_session))


class TestScheduledRun:
    async def test_a_due_house_is_read_and_its_estimate_recorded_unlogged(self, db_session, sites):
        """Nobody pressed anything: a ⌘Z the next morning must take back what
        the person last did, not the night's estimate."""
        budget, asset, profile = await _tracked(db_session)
        run = await _run(db_session)
        assert run.checked == [profile.id]
        assert await _register(db_session, asset) == [(TODAY, MEDIAN, "estimate")]
        logged = await db_session.scalar(
            select(func.count()).select_from(ChangeLog).where(ChangeLog.budget_id == budget.id)
        )
        assert logged == 0
        await db_session.refresh(profile)
        assert profile.next_check_on == date(2027, 1, 9)

    @pytest.mark.parametrize(
        ("cadence", "profile"),
        [
            ("off", {}),
            ("monthly", {"enabled": False}),
            ("monthly", {"next_check_on": TODAY + timedelta(days=1)}),
        ],
    )
    async def test_houses_not_due_are_left_alone(self, db_session, sites, cadence, profile):
        await _tracked(db_session, cadence=cadence, **profile)
        run = await _run(db_session)
        assert run.checked == [] and sites.total == 0

    async def test_a_retired_house_is_not_read(self, db_session, sites):
        _, asset, _ = await _tracked(db_session)
        asset.is_deleted = True
        await db_session.flush()
        assert (await _run(db_session)).checked == []
        assert sites.total == 0

    async def test_an_asset_that_is_no_longer_a_property_is_not_read(self, db_session, sites):
        _, asset, _ = await _tracked(db_session)
        asset.asset_type = "vehicle"
        await db_session.flush()
        assert (await _run(db_session)).checked == []
        assert sites.total == 0

    async def test_a_refused_house_says_why_and_waits_a_cadence(
        self, db_session, sites, monkeypatch
    ):
        monkeypatch.setattr(app_settings, "REALTY_API_KEY", "")
        _, _, profile = await _tracked(db_session, cadence="weekly")
        run = await _run(db_session)
        assert run.refused == [profile.id]
        await db_session.refresh(profile)
        assert "No RealtyAPI key" in profile.last_error
        assert profile.next_check_on == TODAY + timedelta(days=7)
        assert sites.total == 0


# ── net worth before the first check ─────────────────────────────────────────


async def _bought(api_client, budget, asset, day):
    r = await api_client.patch(
        f"/api/v1/{budget.id}/assets/{asset.id}",
        json={"acquired_on": day.isoformat() if day else None},
    )
    assert r.status_code == 200, r.text
    return r.json()


async def _stated_by_month(api_client, budget):
    """The house's figure at each month-end of Oct, Nov, Dec 2026 (Dec is
    today, the 9th)."""
    r = await api_client.get(
        f"/api/v1/{budget.id}/reports/net-worth",
        params={"months": 3, "client_today": TODAY.isoformat()},
    )
    assert r.status_code == 200, r.text
    by_month = {p["date"][:7]: Decimal(str(p["asset_value_total"])) for p in r.json()["points"]}
    return [by_month["2026-10"], by_month["2026-11"], by_month["2026-12"]]


class TestNetWorthHistory:
    """The estimate history counts from the day the house was bought to its
    first register point. On the fixtures the history before today's check
    is:

        Oct 1   Zillow 505,000
        Nov 1   Zillow 509,000
        Nov 2   Quantarium 495,000
        Nov 9   Cotality 400,000
        Dec 1   Zillow 512,300
        Dec 2   Quantarium 499,000

    so with every series live on Nov 30 the median is 495,000 and the mean
    (509k + 495k + 400k) / 3 = 468,000. The page's last sale is Feb 25 2025
    at 498,000 — the price paid, for a house bought before the estimates.
    """

    async def test_the_purchase_date_is_filled_from_the_last_sale(
        self, api_client, db_session, sites
    ):
        """The newer of the two sales on the page — 2018's was the seller's."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        await db_session.refresh(asset)
        assert asset.acquired_on == date(2025, 2, 25)

    async def test_a_date_a_person_gave_is_never_overwritten(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        await _check(api_client, budget, asset)
        await db_session.refresh(asset)
        assert asset.acquired_on == date(2026, 10, 15)

    async def test_undoing_check_now_also_clears_the_filled_date(
        self, api_client, db_session, sites
    ):
        """One press, one undo: the point and the date it filled go together."""
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        await _undo(api_client, budget)
        await db_session.refresh(asset)
        assert asset.acquired_on is None
        assert await _register(db_session, asset) == []

    async def test_the_history_counts_from_the_purchase_date(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        await _check(api_client, budget, asset)
        assert await _stated_by_month(api_client, budget) == [
            Decimal("505000.00"),  # Zillow alone on Oct 15
            Decimal("495000.00"),
            MEDIAN,  # today: the register
        ]
        assert await _register(db_session, asset) == [(TODAY, MEDIAN, "estimate")]

    async def test_the_house_enters_on_the_day_it_was_bought(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        await _check(api_client, budget, asset)
        body = (
            await api_client.get(
                f"/api/v1/{budget.id}/reports/net-worth",
                params={"months": 3, "client_today": TODAY.isoformat()},
            )
        ).json()
        entries = [e for p in body["points"] for e in p["entries"] if e["kind"] == "stated_asset"]
        assert [(e["day"], Decimal(str(e["amount"]))) for e in entries] == [
            ("2026-10-15", Decimal("505000.00"))
        ]

    async def test_nothing_counts_before_the_purchase_date(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 11, 5))
        await _check(api_client, budget, asset)
        months = await _stated_by_month(api_client, budget)
        assert months[0] == 0  # October: someone else's house
        assert months[1] == Decimal("495000.00")

    async def test_without_a_purchase_date_the_register_is_all_that_counts(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        cleared = await _bought(api_client, budget, asset, None)
        assert cleared["acquired_on"] is None
        assert await _stated_by_month(api_client, budget) == [0, 0, MEDIAN]

    async def test_leaving_the_date_out_of_an_edit_keeps_it(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        r = await api_client.patch(
            f"/api/v1/{budget.id}/assets/{asset.id}", json={"name": "Harborstone Home"}
        )
        assert r.json()["acquired_on"] == "2026-10-15"

    async def test_choosing_the_mean_moves_the_history(self, api_client, db_session, sites):
        """Served, not stored: the register keeps the median it recorded,
        the months before it follow the choice."""
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        await _check(api_client, budget, asset)
        await api_client.put(
            f"/api/v1/{budget.id}/property-valuations/settings", json={"blend": "mean"}
        )
        months = await _stated_by_month(api_client, budget)
        assert months[1] == Decimal("468000.00")
        assert months[2] == MEDIAN

    async def test_a_value_typed_inside_the_history_wins_from_its_date(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2026, 10, 15))
        await _check(api_client, budget, asset)
        r = await api_client.post(
            f"/api/v1/{budget.id}/assets/{asset.id}/values",
            json={"value": 520000, "date": "2026-11-20", "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 201, r.text
        assert await _stated_by_month(api_client, budget) == [
            Decimal("505000.00"),
            Decimal("520000.00"),  # the appraisal, not the estimates
            MEDIAN,
        ]

    async def _start(self, api_client, budget, asset):
        r = await api_client.get(f"/api/v1/{budget.id}/assets/{asset.id}/property")
        return r.json()["net_worth_start"]

    async def _september(self, api_client, budget):
        r = await api_client.get(
            f"/api/v1/{budget.id}/reports/net-worth",
            params={"months": 6, "client_today": TODAY.isoformat()},
        )
        by_month = {p["date"][:7]: Decimal(str(p["asset_value_total"])) for p in r.json()["points"]}
        return by_month["2026-09"]

    async def test_bought_before_the_estimates_counts_the_price_paid_until_they_begin(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)  # fills Feb 25 2025 from the sale
        assert await self._september(api_client, budget) == Decimal("498000")
        assert (await _stated_by_month(api_client, budget))[0] == Decimal("505000.00")
        start = await self._start(api_client, budget, asset)
        assert start["counted_from"] == "2025-02-25"
        assert start["estimates_begin"] == "2026-10-01"
        assert Decimal(str(start["paid"])) == Decimal("498000")

    async def test_bought_before_the_estimates_with_no_sale_on_record(
        self, api_client, db_session, sites
    ):
        """Counted from the first estimate, and the page says so."""
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2016, 6, 1))
        await _check(api_client, budget, asset)
        assert await self._september(api_client, budget) == 0
        start = await self._start(api_client, budget, asset)
        assert (start["counted_from"], start["paid"]) == ("2026-10-01", None)

    async def test_what_was_paid_typed_on_the_day_counts_from_then(
        self, api_client, db_session, sites
    ):
        budget, asset = await _setup(api_client, db_session)
        await _bought(api_client, budget, asset, date(2016, 6, 1))
        await _check(api_client, budget, asset)
        r = await api_client.post(
            f"/api/v1/{budget.id}/assets/{asset.id}/values",
            json={"value": 402000, "date": "2016-06-01", "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 201, r.text
        assert await self._september(api_client, budget) == Decimal("402000")
        # …and the estimates still count once they begin.
        assert (await _stated_by_month(api_client, budget))[0] == Decimal("505000.00")
        start = await self._start(api_client, budget, asset)
        assert (start["counted_from"], start["paid"]) == ("2016-06-01", None)

    async def test_no_purchase_date_serves_no_start(self, api_client, db_session, sites):
        budget, asset = await _setup(api_client, db_session)
        await _check(api_client, budget, asset)
        await _bought(api_client, budget, asset, None)
        assert await self._start(api_client, budget, asset) is None
