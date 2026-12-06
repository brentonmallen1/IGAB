"""The wishlist is visible to ⌘Z.

Born from a real miss: deleting a wish recorded nothing, so undo-latest
silently reverted an older, unrelated change. The rule now (see
change_log.py's docstring): every user-visible mutation records. These walk
the whole wishlist surface through the API and the same /changes/undo and
/changes/redo endpoints the keys hit.
"""

from datetime import date, timedelta

from .factories import create_budget

TODAY = date(2026, 9, 15)


async def _budget(db_session, api_client):
    return await create_budget(db_session, api_client.test_user)


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Trailhead Outfitters tent")
    body.setdefault("price", "300")
    body.setdefault("cooling_days", 0)
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(_url(budget), json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _post(api_client, budget, item, action, **body):
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(f"{_url(budget)}/{item['id']}/{action}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def _undo(api_client, budget):
    r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
    assert r.status_code == 200, r.text
    return r.json()


async def _redo(api_client, budget):
    r = await api_client.post(f"/api/v1/{budget.id}/changes/redo")
    assert r.status_code == 200, r.text
    return r.json()


async def _items(api_client, budget):
    r = await api_client.get(_url(budget), params={"today": TODAY.isoformat()})
    return r.json()["items"]


async def _one(api_client, budget):
    [row] = await _items(api_client, budget)
    return row


async def _tags(api_client, budget):
    return {t["name"]: t for t in (await api_client.get(f"{_url(budget)}/tags")).json()}


class TestItems:
    async def test_create_undoes_away_and_redoes_back(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("wishlist_item", "create")
        assert await _items(api_client, budget) == []
        await _redo(api_client, budget)
        assert [w["id"] for w in await _items(api_client, budget)] == [wish["id"]]

    async def test_delete_restores_that_item_not_something_else(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, url="https://trailhead.example/t", notes="green")
        r = await api_client.delete(f"{_url(budget)}/{wish['id']}")
        assert r.status_code == 204
        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("wishlist_item", "delete")
        restored = await _one(api_client, budget)
        assert restored["id"] == wish["id"]
        assert (restored["url"], restored["notes"]) == ("https://trailhead.example/t", "green")
        assert restored["added_on"] == wish["added_on"]

    async def test_an_edit_restores_every_field(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, vendor="Trailhead Outfitters")
        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}",
            json={
                "name": "Canoe",
                "vendor": "Copperpot Kitchen",
                "price": "950",
                "cooling_days": 30,
                "check_cadence": "weekly",
                "mark_kind": "drop_pct",
                "mark_value": "10",
            },
        )
        assert r.status_code == 200, r.text
        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("wishlist_item", "update")
        row = await _one(api_client, budget)
        assert (row["name"], row["vendor"], row["price"]) == (
            "Trailhead Outfitters tent",
            "Trailhead Outfitters",
            300,
        )
        assert (row["cooling_until"], row["cooling_days"]) == (wish["cooling_until"], 0)
        assert (row["check_cadence"], row["mark_kind"], row["mark_value"], row["mark_from"]) == (
            "off",
            "none",
            None,
            None,
        )


class TestEndings:
    async def test_bought_undoes_to_wanted_and_redoes(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        await _post(api_client, budget, wish, "bought", on=TODAY.isoformat(), paid="280")
        await _undo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["bought_on"], row["paid"]) == ("wanted", None, None)
        await _redo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["bought_on"], row["paid"]) == ("bought", TODAY.isoformat(), 280)

    async def test_bought_gives_back_the_priority_it_cleared(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        await _post(api_client, budget, wish, "priority", on=True)
        await _post(api_client, budget, wish, "bought", on=TODAY.isoformat())
        await _undo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["is_priority"]) == ("wanted", True)

    async def test_let_go_undoes_with_its_reason(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget)
        await _post(api_client, budget, wish, "let-go", reason="Borrowed one.")
        await _undo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["let_go_on"], row["let_go_reason"]) == ("wanted", None, None)
        await _redo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["let_go_reason"]) == ("let_go", "Borrowed one.")

    async def test_put_back_undoes_to_let_go_with_the_old_cool_off(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        wish = await _add(api_client, budget, cooling_days=10)
        await _post(api_client, budget, wish, "let-go", reason="Not now.")
        later = TODAY + timedelta(days=20)
        await _post(api_client, budget, wish, "put-back", client_today=later.isoformat())
        await _undo(api_client, budget)
        row = await _one(api_client, budget)
        assert (row["status"], row["let_go_reason"], row["cooling_until"], row["added_on"]) == (
            "let_go",
            "Not now.",
            wish["cooling_until"],
            wish["added_on"],
        )


class TestPriority:
    async def test_one_undo_puts_both_back(self, db_session, api_client):
        """Setting a priority that replaces another is one batch: ⌘Z
        restores the old one and clears the new, never leaving two."""
        budget = await _budget(db_session, api_client)
        tent = await _add(api_client, budget, name="Tent")
        stove = await _add(api_client, budget, name="Stove")
        await _post(api_client, budget, tent, "priority", on=True)
        await _post(api_client, budget, stove, "priority", on=True)

        await _undo(api_client, budget)
        pinned = {w["name"] for w in await _items(api_client, budget) if w["is_priority"]}
        assert pinned == {"Tent"}

        await _redo(api_client, budget)
        pinned = {w["name"] for w in await _items(api_client, budget) if w["is_priority"]}
        assert pinned == {"Stove"}

    async def test_an_add_that_takes_the_priority_undoes_as_one(self, db_session, api_client):
        """The add form's "Make it the household's priority": the new item,
        and the one it took over from, come back with one ⌘Z."""
        budget = await _budget(db_session, api_client)
        tent = await _add(api_client, budget, name="Tent", owner_user_id=None)
        await _post(api_client, budget, tent, "priority", on=True)
        stove = await _add(api_client, budget, name="Stove", owner_user_id=None, is_priority=True)
        assert stove["is_priority"] is True
        pinned = {w["name"] for w in await _items(api_client, budget) if w["is_priority"]}
        assert pinned == {"Stove"}

        await _undo(api_client, budget)
        rows = await _items(api_client, budget)
        assert [(w["name"], w["is_priority"]) for w in rows] == [("Tent", True)]

    async def test_an_edit_that_takes_the_priority_undoes_as_one(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        tent = await _add(api_client, budget, name="Tent", owner_user_id=None)
        stove = await _add(api_client, budget, name="Stove", owner_user_id=None)
        await _post(api_client, budget, tent, "priority", on=True)
        r = await api_client.patch(
            f"{_url(budget)}/{stove['id']}",
            json={"price": "45", "is_priority": True, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 200, r.text
        assert r.json()["is_priority"] is True

        await _undo(api_client, budget)
        rows = {w["name"]: w for w in await _items(api_client, budget)}
        assert rows["Tent"]["is_priority"] is True
        assert (rows["Stove"]["is_priority"], rows["Stove"]["price"]) == (False, 300)

    async def test_an_edit_that_leaves_it_out_leaves_the_priority(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        tent = await _add(api_client, budget, name="Tent")
        await _post(api_client, budget, tent, "priority", on=True)
        r = await api_client.patch(
            f"{_url(budget)}/{tent['id']}",
            json={"price": "310", "client_today": TODAY.isoformat()},
        )
        assert r.json()["is_priority"] is True

    async def test_undo_refuses_to_make_a_second_priority(self, db_session, api_client):
        """Undoing an old un-pin while the owner has pinned something else
        since would make two. It says so rather than breaking the rule."""
        budget = await _budget(db_session, api_client)
        tent = await _add(api_client, budget, name="Tent")
        stove = await _add(api_client, budget, name="Stove")
        await _post(api_client, budget, tent, "priority", on=True)
        await _post(api_client, budget, tent, "priority", on=False)
        await _post(api_client, budget, stove, "priority", on=True)

        changes = (await api_client.get(f"/api/v1/{budget.id}/changes")).json()["changes"]
        unpin = next(
            c
            for c in changes
            if c["entity_id"] == tent["id"]
            and c["action"] == "update"
            and (c.get("before") or {}).get("is_priority") is True
        )
        r = await api_client.post(f"/api/v1/{budget.id}/changes/{unpin['id']}/undo")
        assert r.status_code == 409, r.text
        pinned = {w["name"] for w in await _items(api_client, budget) if w["is_priority"]}
        assert pinned == {"Stove"}


class TestTags:
    async def _tag(self, api_client, budget, name):
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": name})
        assert r.status_code == 201, r.text
        return r.json()

    async def test_create_and_rename(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        r = await api_client.patch(
            f"{_url(budget)}/tags/{camping['id']}", json={"name": "Outdoors"}
        )
        assert r.status_code == 200
        await _undo(api_client, budget)
        assert list(await _tags(api_client, budget)) == ["Camping"]
        await _undo(api_client, budget)
        assert await _tags(api_client, budget) == {}
        await _redo(api_client, budget)
        assert list(await _tags(api_client, budget)) == ["Camping"]

    async def test_an_items_tags(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        outdoors = await self._tag(api_client, budget, "Outdoors")
        wish = await _add(api_client, budget, tag_ids=[camping["id"]])
        r = await api_client.patch(
            f"{_url(budget)}/{wish['id']}", json={"tag_ids": [outdoors["id"]]}
        )
        assert r.json()["tag_ids"] == [outdoors["id"]]
        await _undo(api_client, budget)
        assert (await _one(api_client, budget))["tag_ids"] == [camping["id"]]
        await _redo(api_client, budget)
        assert (await _one(api_client, budget))["tag_ids"] == [outdoors["id"]]

    async def test_create_with_tags_undoes_as_one(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        await _add(api_client, budget, tag_ids=[camping["id"]])
        await _undo(api_client, budget)
        assert await _items(api_client, budget) == []
        assert (await _tags(api_client, budget))["Camping"]["wanted"] == 0

    async def test_delete_puts_it_back_on_the_same_items(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        tent = await _add(api_client, budget, name="Tent", tag_ids=[camping["id"]])
        stove = await _add(api_client, budget, name="Stove", tag_ids=[camping["id"]])
        await _add(api_client, budget, name="Headphones")
        r = await api_client.delete(f"{_url(budget)}/tags/{camping['id']}")
        assert r.status_code == 204

        undone = await _undo(api_client, budget)
        assert (undone["entity_type"], undone["action"]) == ("wishlist_tag", "delete")
        tagged = {w["id"] for w in await _items(api_client, budget) if w["tag_ids"]}
        assert tagged == {tent["id"], stove["id"]}

        await _redo(api_client, budget)
        assert await _tags(api_client, budget) == {}
        assert all(w["tag_ids"] == [] for w in await _items(api_client, budget))

    async def test_undoing_a_delete_refuses_a_name_taken_since(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        await api_client.delete(f"{_url(budget)}/tags/{camping['id']}")
        await self._tag(api_client, budget, "camping")
        changes = (await api_client.get(f"/api/v1/{budget.id}/changes")).json()["changes"]
        deleted = next(
            c for c in changes if c["entity_type"] == "wishlist_tag" and c["action"] == "delete"
        )
        r = await api_client.post(f"/api/v1/{budget.id}/changes/{deleted['id']}/undo")
        assert r.status_code == 409, r.text

    async def test_merge_undoes_as_one(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        camping = await self._tag(api_client, budget, "Camping")
        outdoors = await self._tag(api_client, budget, "Outdoors")
        tent = await _add(api_client, budget, name="Tent", tag_ids=[camping["id"]])
        both = await _add(api_client, budget, name="Stove", tag_ids=[camping["id"], outdoors["id"]])
        r = await api_client.post(
            f"{_url(budget)}/tags/{camping['id']}/merge", json={"into": outdoors["id"]}
        )
        assert r.status_code == 200, r.text

        await _undo(api_client, budget)
        tags = await _tags(api_client, budget)
        assert {n: t["wanted"] for n, t in tags.items()} == {"Camping": 2, "Outdoors": 1}
        items = {w["id"]: set(w["tag_ids"]) for w in await _items(api_client, budget)}
        assert items == {
            tent["id"]: {camping["id"]},
            both["id"]: {camping["id"], outdoors["id"]},
        }

        await _redo(api_client, budget)
        tags = await _tags(api_client, budget)
        assert {n: t["wanted"] for n, t in tags.items()} == {"Outdoors": 2}


class TestSettings:
    async def test_the_usual_cool_off(self, db_session, api_client):
        budget = await _budget(db_session, api_client)
        await api_client.put(f"{_url(budget)}/settings", json={"cooling_days": 9})
        await _undo(api_client, budget)
        settings = (await api_client.get(_url(budget))).json()["settings"]
        assert settings == {"cooling_days": 30}
