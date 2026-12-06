"""Restoring a snapshot taken before the wishlist rebuild.

The file still carries the old rows — `open`, `cost`, `done_at`, projects,
two pins for one person. Read as they are, they would book a status nothing
reads, lose every price, and fail the restore on the one-priority index.
The restore reads them the way migration a9e3c5d17f42 rewrote live wishlists
(`guide.wishlist_legacy`, whose unit tests hold the cases).
"""

import io
import json
import uuid
import zipfile
from datetime import date

import pytest

from igab.config import settings

from .factories import create_budget, create_category, create_category_group

BEFORE_REBUILD = "e4b7c1a9d256"
TODAY = date(2026, 9, 15)


@pytest.fixture
def snapshot_store(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "BACKUPS_DIR", str(tmp_path))
    return tmp_path


def _old_item(budget_id, name, priority, **extra):
    return {
        "id": str(uuid.uuid4()),
        "budget_id": str(budget_id),
        "project_id": None,
        "name": name,
        "url": None,
        "notes": None,
        "cost": "100.0000",
        "category_id": None,
        "owns_envelope": False,
        "priority": priority,
        "status": "open",
        "cooling_until": None,
        "last_affirmed_at": None,
        "done_at": None,
        "created_at": f"2026-06-01T00:00:0{priority}+00:00",
        "updated_at": "2026-06-01T00:00:00+00:00",
        "is_priority": False,
        "is_deleted": False,
        "owner_user_id": None,
        "wait_reason": None,
        "dropped_at": None,
        "added_on": "2026-06-01",
        "affirmed_on": None,
        **extra,
    }


def _as_legacy(body: bytes, items: list[dict], projects: list[dict]) -> bytes:
    """This budget's snapshot, rewritten as the old schema exported it."""
    source = zipfile.ZipFile(io.BytesIO(body))
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        for info in source.infolist():
            data = source.read(info.filename)
            if info.filename == "manifest.json":
                manifest = json.loads(data)
                manifest["alembic_revision"] = BEFORE_REBUILD
                manifest["columns"]["wishlist_items"] = list(items[0])
                manifest["columns"]["wishlist_projects"] = list(projects[0])
                for gone in ("wishlist_tags", "wishlist_item_tags"):
                    manifest["columns"].pop(gone, None)
                data = json.dumps(manifest).encode()
            elif info.filename == "tables/wishlist_items.ndjson":
                data = "".join(json.dumps(i) + "\n" for i in items).encode()
            elif info.filename in (
                "tables/wishlist_tags.ndjson",
                "tables/wishlist_item_tags.ndjson",
            ):
                continue
            target.writestr(info, data)
        target.writestr(
            "tables/wishlist_projects.ndjson",
            "".join(json.dumps(p) + "\n" for p in projects),
        )
    return out.getvalue()


async def test_an_old_wishlist_restores_as_the_migration_would_have_left_it(
    db_session, api_client, snapshot_store
):
    jane = api_client.test_user
    budget = await create_budget(db_session, jane)
    group = await create_category_group(db_session, budget, "Wishlist")
    camping_env = await create_category(db_session, budget, group, "Camping")
    await db_session.commit()

    project = {
        "id": str(uuid.uuid4()),
        "budget_id": str(budget.id),
        "name": "Camping",
        "category_id": str(camping_env.id),
        "notes": "Lake trip in August",
        "sort_order": 0,
        "is_deleted": False,
        "created_at": "2026-06-01T00:00:00+00:00",
        "updated_at": "2026-06-01T00:00:00+00:00",
    }
    tent = _old_item(
        budget.id,
        "Trailhead Outfitters tent",
        0,
        project_id=project["id"],
        is_priority=True,
        owner_user_id=str(jane.id),
        cost="300.0000",
        cooling_until="2026-06-11",
    )
    boots = _old_item(budget.id, "Boots", 1, is_priority=True, owner_user_id=str(jane.id))
    lamp = _old_item(budget.id, "Desk lamp", 2, status="done", done_at="2026-07-02")
    kayak = _old_item(budget.id, "Kayak", 3, status="dropped", dropped_at="2026-07-09")

    exported = await api_client.get(f"/api/v1/budgets/{budget.id}/snapshot")
    assert exported.status_code == 200, exported.text
    legacy = _as_legacy(exported.content, [tent, boots, lamp, kayak], [project])
    r = await api_client.post(
        f"/api/v1/budgets/{budget.id}/snapshot/restore",
        files={"file": ("snapshot.igab.zip", legacy, "application/zip")},
        data={"confirm_name": budget.name, "pre_snapshot": "false"},
    )
    assert r.status_code == 200, r.text

    listed = (
        await api_client.get(f"/api/v1/{budget.id}/wishlist", params={"today": TODAY.isoformat()})
    ).json()
    items = {i["name"]: i for i in listed["items"]}
    assert {n: i["status"] for n, i in items.items()} == {
        "Trailhead Outfitters tent": "wanted",
        "Boots": "wanted",
        "Desk lamp": "bought",
        "Kayak": "let_go",
    }
    assert items["Trailhead Outfitters tent"]["price"] == 300
    assert items["Trailhead Outfitters tent"]["cooling_days"] == 10
    assert items["Boots"]["cooling_days"] is None
    assert items["Desk lamp"]["bought_on"] == "2026-07-02"
    assert items["Kayak"]["let_go_on"] == "2026-07-09"
    # One pin per owner, the first in the old queue.
    assert [n for n, i in items.items() if i["is_priority"]] == ["Trailhead Outfitters tent"]
    # The project became a tag, its notes and envelope travelled to its item.
    [tag] = listed["tags"]
    assert (tag["name"], tag["item_count"]) == ("Camping", 1)
    tent_row = items["Trailhead Outfitters tent"]
    assert tent_row["tag_ids"] == [tag["id"]]
    assert tent_row["notes"] == "Lake trip in August"
    assert tent_row["envelope"]["name"] == "Camping"


async def test_a_wish_keeps_its_owner_through_a_restore(db_session, api_client, snapshot_store):
    """A wish's owner is a person, not a row in the file. Restored in place
    it is still theirs; it used to fail the whole restore instead ("points
    into users, which a snapshot does not carry")."""
    budget = await create_budget(db_session, api_client.test_user)
    await db_session.commit()
    r = await api_client.post(
        f"/api/v1/{budget.id}/wishlist",
        json={"name": "Kayak", "price": "600", "client_today": TODAY.isoformat()},
    )
    assert r.status_code == 201, r.text
    exported = await api_client.get(f"/api/v1/budgets/{budget.id}/snapshot")
    r = await api_client.post(
        f"/api/v1/budgets/{budget.id}/snapshot/restore",
        files={"file": ("snapshot.igab.zip", exported.content, "application/zip")},
        data={"confirm_name": budget.name, "pre_snapshot": "false"},
    )
    assert r.status_code == 200, r.text
    [item] = (await api_client.get(f"/api/v1/{budget.id}/wishlist")).json()["items"]
    assert item["owner_user_id"] == str(api_client.test_user.id)
