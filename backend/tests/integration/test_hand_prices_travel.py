"""A price entered by hand travels in a budget snapshot; a page's reading
does not (`snapshot_format.PARTLY_CARRIED`).

A hand price is the household's own record — seen in a shop, on a flyer —
and nothing can read it again, so a backup that lost it lost something.
It lands on its item by the item's id in the copy: a new one when the file
becomes a new budget, the same one when it restores the budget in place.
A page's reading stays behind: its picture is a file the snapshot does not
carry, and the page can be read again in a second.
"""

import io
import json
import zipfile
from datetime import timedelta
from decimal import Decimal
from uuid import UUID

import pytest
from sqlalchemy import select

from igab.config import settings as app_settings
from igab.db.models import PageSnapshot, WishlistItem

from .factories import create_budget
from .test_hand_prices import TODAY, _add, _page_reading
from .test_page_readings import _wish


@pytest.fixture(autouse=True)
def stores(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path / "attachments"))
    monkeypatch.setattr(app_settings, "BACKUPS_DIR", str(tmp_path / "backups"))


async def _export(api_client, budget_id) -> bytes:
    r = await api_client.get(f"/api/v1/budgets/{budget_id}/snapshot")
    assert r.status_code == 200, r.text
    return r.content


def _member(body: bytes, table: str) -> list[dict]:
    with zipfile.ZipFile(io.BytesIO(body)) as archive:
        raw = archive.read(f"tables/{table}.ndjson").decode()
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


async def _snapshots(db_session, budget_id) -> list[PageSnapshot]:
    rows = await db_session.execute(
        select(PageSnapshot)
        .where(PageSnapshot.budget_id == budget_id)
        .order_by(PageSnapshot.seen_at, PageSnapshot.id)
        .execution_options(populate_existing=True)
    )
    return list(rows.scalars())


@pytest.fixture
async def priced(api_client, db_session):
    """A budget with one wish, a price seen in a shop, and its page's reading."""
    budget = await create_budget(db_session, api_client.test_user)
    wish = await _wish(api_client, budget)
    r = await _add(
        api_client, budget, wish, price="329", day=TODAY - timedelta(days=2), note="In store"
    )
    assert r.status_code == 201, r.text
    await _page_reading(db_session, budget, 349.0)
    return budget, wish


class TestTheFile:
    async def test_it_holds_the_hand_price_and_not_the_pages_reading(self, api_client, priced):
        budget, wish = priced
        body = await _export(api_client, budget.id)
        (row,) = _member(body, "page_snapshots")
        assert (row["source"], row["wish_id"], row["price"], row["note"]) == (
            "hand",
            wish["id"],
            "329.0000",
            "In store",
        )
        assert row["screenshot_path"] is None

    async def test_the_manifest_counts_what_it_holds(self, api_client, priced):
        budget, _ = priced
        body = await _export(api_client, budget.id)
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
        assert manifest["row_counts"]["page_snapshots"] == 1
        assert "page_snapshots" not in manifest["omitted_tables"]


class TestACopy:
    async def test_the_hand_price_lands_on_the_copys_own_item(self, api_client, db_session, priced):
        budget, wish = priced
        r = await api_client.post(
            "/api/v1/budgets/import-snapshot",
            files={"file": ("s.igab.zip", await _export(api_client, budget.id), "application/zip")},
            data={"name": "Copy"},
        )
        assert r.status_code == 201, r.text
        copy_id = UUID(r.json()["budget_id"])

        (item_id,) = (
            await db_session.execute(
                select(WishlistItem.id).where(WishlistItem.budget_id == copy_id)
            )
        ).scalars()
        (kept,) = await _snapshots(db_session, copy_id)
        assert item_id != UUID(wish["id"])
        assert (kept.source, kept.wish_id, kept.price, kept.seen_on) == (
            "hand",
            item_id,
            Decimal("329.0000"),
            TODAY - timedelta(days=2),
        )
        # Who entered it: kept, as they are a member of the copy.
        assert kept.user_id == api_client.test_user.id

        listed = (await api_client.get(f"/api/v1/{copy_id}/wishlist")).json()["items"]
        assert listed[0]["price_seen"]["price"] == 329.0

    async def test_the_original_keeps_both(self, api_client, db_session, priced):
        budget, _ = priced
        await api_client.post(
            "/api/v1/budgets/import-snapshot",
            files={"file": ("s.igab.zip", await _export(api_client, budget.id), "application/zip")},
        )
        assert [s.source for s in await _snapshots(db_session, budget.id)] == ["hand", "check"]


class TestARestoreInPlace:
    async def test_the_hand_price_comes_back_on_the_same_item(self, api_client, db_session, priced):
        budget, wish = priced
        body = await _export(api_client, budget.id)
        # Removed after the backup was taken.
        (hand_id,) = [s.id for s in await _snapshots(db_session, budget.id) if s.source == "hand"]
        r = await api_client.delete(f"/api/v1/{budget.id}/wishlist/{wish['id']}/prices/{hand_id}")
        assert r.status_code == 200, r.text

        r = await api_client.post(
            f"/api/v1/budgets/{budget.id}/snapshot/restore",
            files={"file": ("s.igab.zip", body, "application/zip")},
            data={"confirm_name": budget.name, "pre_snapshot": "false"},
        )
        assert r.status_code == 200, r.text
        (back,) = await _snapshots(db_session, budget.id)
        assert (back.id, back.wish_id, back.source) == (hand_id, UUID(wish["id"]), "hand")


class TestAFileThatSaysMore:
    async def test_a_pages_reading_and_a_picture_path_are_not_taken_in(
        self, api_client, db_session, priced
    ):
        """An export never writes either; a hand-assembled file that does is
        read as an export would have written it."""
        budget, _ = priced
        body = await _export(api_client, budget.id)
        (hand,) = _member(body, "page_snapshots")
        forged_hand = {**hand, "screenshot_path": "../../etc/passwd"}
        reading = {
            **hand,
            "id": "00000000-0000-0000-0000-0000000000aa",
            "source": "check",
            "wish_id": None,
            "url": "https://shop.example.com/desks/oak",
            "link_key": "https://shop.example.com/desks/oak",
            "final_url": "https://shop.example.com/desks/oak",
            "via": "direct",
            "seen_on": None,
        }
        out = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(body)) as src, zipfile.ZipFile(out, "w") as dst:
            for name in src.namelist():
                data = src.read(name)
                if name == "tables/page_snapshots.ndjson":
                    data = "\n".join(json.dumps(r) for r in (forged_hand, reading)).encode()
                dst.writestr(name, data)

        r = await api_client.post(
            "/api/v1/budgets/import-snapshot",
            files={"file": ("s.igab.zip", out.getvalue(), "application/zip")},
            data={"name": "Copy"},
        )
        assert r.status_code == 201, r.text
        (kept,) = await _snapshots(db_session, UUID(r.json()["budget_id"]))
        assert (kept.source, kept.screenshot_path) == ("hand", None)
