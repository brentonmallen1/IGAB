"""Migration a9e3c5d17f42: the wishlist stops owning envelopes.

Upgraded through the real chain to the revision before, a household's old
wishlist inserted as the old schema had it, then upgraded to head — and down
and up again, which must run on what the first upgrade made.
"""

import json
import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine, insert, text

from .emergency_fund_adoption_cases import _t, insert_budget
from .test_migrations_match_models import _run_migrations, _url, scratch_dbs  # noqa: F401

BEFORE = "e4b7c1a9d256"


def _one(conn, sql, **params):
    return conn.execute(text(sql), params).scalar_one()


def _rows(conn, sql, **params):
    return conn.execute(text(sql), params).all()


def _project(conn, budget_id, name, sort_order, *, notes=None, category_id=None, deleted=False):
    project_id = uuid.uuid4()
    conn.execute(
        text(
            "INSERT INTO wishlist_projects"
            " (id, budget_id, name, notes, category_id, sort_order, is_deleted)"
            " VALUES (:i, :b, :n, :notes, :c, :s, :d)"
        ),
        {
            "i": project_id,
            "b": budget_id,
            "n": name,
            "notes": notes,
            "c": category_id,
            "s": sort_order,
            "d": deleted,
        },
    )
    return project_id


def _item(conn, budget_id, name, priority, **values):
    item_id = uuid.uuid4()
    row = {
        "id": item_id,
        "budget_id": budget_id,
        "name": name,
        "cost": Decimal("100"),
        "owns_envelope": False,
        "priority": priority,
        "status": "open",
        "added_on": date(2026, 6, 1),
        **values,
    }
    cols = ", ".join(row)
    params = ", ".join(f":{k}" for k in row)
    conn.execute(text(f"INSERT INTO wishlist_items ({cols}) VALUES ({params})"), row)
    return item_id


def test_migration_rebuilds_the_wishlist(scratch_dbs):  # noqa: F811
    database, _ = scratch_dbs
    _run_migrations(database, BEFORE)
    engine = create_engine(_url(database))
    try:
        with engine.begin() as conn:
            budget_id = insert_budget(conn, "Household")
            jane = _one(conn, "SELECT user_id FROM budgets WHERE id = :b", b=budget_id)
            sam = conn.execute(
                insert(_t("users"))
                .values(email=f"{uuid.uuid4().hex[:8]}@example.test", password_hash="x" * 60)
                .returning(_t("users").c.id)
            ).scalar_one()

            # The Wishlist group, keyed, with an envelope a wish owns: money
            # assigned into it and a savings goal on it.
            group = conn.execute(
                insert(_t("category_groups"))
                .values(budget_id=budget_id, name="Wishlist", sort_order=5, system_key="wishlist")
                .returning(_t("category_groups").c.id)
            ).scalar_one()
            tent_env = conn.execute(
                insert(_t("categories"))
                .values(budget_id=budget_id, category_group_id=group, name="Tent", sort_order=0)
                .returning(_t("categories").c.id)
            ).scalar_one()
            camp_env = conn.execute(
                insert(_t("categories"))
                .values(budget_id=budget_id, category_group_id=group, name="Camping", sort_order=1)
                .returning(_t("categories").c.id)
            ).scalar_one()
            conn.execute(
                insert(_t("budget_assignments")).values(
                    budget_id=budget_id,
                    category_id=tent_env,
                    month=date(2026, 6, 1),
                    assigned=Decimal("120"),
                )
            )
            conn.execute(
                insert(_t("category_targets")).values(
                    category_id=tent_env,
                    target_type="savings_balance",
                    target_amount=Decimal("300"),
                    target_date=date(2026, 12, 1),
                )
            )
            # The derived tag on the envelope.
            derived = conn.execute(
                insert(_t("tags"))
                .values(budget_id=budget_id, name="Wishlist", system_key="wishlist")
                .returning(_t("tags").c.id)
            ).scalar_one()
            conn.execute(insert(_t("category_tags")).values(category_id=tent_env, tag_id=derived))
            conn.execute(
                insert(_t("guide_state")).values(
                    budget_id=budget_id,
                    key="wishlist",
                    value={"cooling_days": 14, "review_after_days": 90},
                )
            )

            # Two projects whose names agree but for case share one tag; a
            # deleted project makes none.
            # Whitespace is trimmed as `str.strip()` trims it (the legacy
            # snapshot path), tabs and newlines included, not only spaces.
            camping = _project(
                conn, budget_id, "Camping", 0, notes="Lake trip in August\n", category_id=camp_env
            )
            camping_twin = _project(conn, budget_id, "camping\t", 1)
            gone = _project(conn, budget_id, "Kitchen", 2, deleted=True)

            tent = _item(
                conn,
                budget_id,
                "Trailhead Outfitters tent",
                0,
                project_id=camping,
                category_id=tent_env,
                owns_envelope=True,
                notes="Two-person",
                is_priority=True,
                owner_user_id=jane,
            )
            stove = _item(
                conn,
                budget_id,
                "Camp stove",
                1,
                project_id=camping,
                cooling_until=date(2026, 6, 15),
            )
            lantern = _item(conn, budget_id, "Lantern", 2, project_id=camping_twin)
            # Jane's second pin, later in the queue: cleared.
            boots = _item(conn, budget_id, "Boots", 3, is_priority=True, owner_user_id=jane)
            # Sam's only pin: kept. A household pin: kept.
            headphones = _item(
                conn, budget_id, "Bytewise headphones", 4, is_priority=True, owner_user_id=sam
            )
            pan = _item(conn, budget_id, "Copperpot Kitchen pan", 5, is_priority=True)
            # A pin on something already bought never collides.
            bought = _item(
                conn,
                budget_id,
                "Desk lamp",
                6,
                status="done",
                done_at=date(2026, 7, 2),
                is_priority=True,
                owner_user_id=jane,
            )
            dropped = _item(
                conn,
                budget_id,
                "Kayak",
                7,
                status="dropped",
                dropped_at=date(2026, 7, 9),
                project_id=gone,
            )
            conn.execute(
                insert(_t("change_log")).values(
                    budget_id=budget_id,
                    entity_type="wishlist_item",
                    entity_id=bought,
                    action="update",
                    before={"status": "open", "cost": "100.0000", "priority": 6},
                    after={"status": "done", "done_at": "2026-07-02", "cost": "100.0000"},
                )
            )
            # Undo records the migration's own changes must follow, or the
            # latest reads "edited since" and ⌘Z stops: the tent's notes gain
            # the project's, the stove takes the project's envelope, Boots
            # loses the pin; and a queue move alone becomes a no-op.
            for entity_id, before, after in (
                (
                    tent,
                    {"name": "Tent", "notes": "Two-person", "project_id": str(camping)},
                    {
                        "name": "Trailhead Outfitters tent",
                        "notes": "Two-person",
                        "project_id": str(camping),
                    },
                ),
                (
                    stove,
                    {
                        "name": "Stove",
                        "category_id": None,
                        "notes": None,
                        "project_id": str(camping),
                    },
                    {
                        "name": "Camp stove",
                        "category_id": None,
                        "notes": None,
                        "project_id": str(camping),
                    },
                ),
                (
                    boots,
                    {"name": "Boot", "is_priority": False, "status": "open"},
                    {"name": "Boots", "is_priority": True, "status": "open"},
                ),
                (headphones, {"priority": 4, "status": "open"}, {"priority": 3, "status": "open"}),
            ):
                conn.execute(
                    insert(_t("change_log")).values(
                        budget_id=budget_id,
                        entity_type="wishlist_item",
                        entity_id=entity_id,
                        action="update",
                        before=before,
                        after=after,
                    )
                )
            # A category's tag set naming the derived tag beside another.
            other_tag = "00000000-0000-0000-0000-0000000000aa"
            conn.execute(
                insert(_t("change_log")).values(
                    budget_id=budget_id,
                    entity_type="category_tags",
                    entity_id=tent_env,
                    action="update",
                    before={"_tag_ids": [other_tag]},
                    after={"_tag_ids": sorted([str(derived), other_tag])},
                )
            )
            # A create's `before` and a delete's `after` are JSON null, which
            # is how the column stores None, and some older rows hold SQL
            # NULL. v2026.12.3's upgrade died on the first of these on a real
            # install: "cannot delete from scalar".
            for entity_id, action, before, after in (
                (dropped, "create", "'null'::jsonb", """'{"status": "open", "cost": "7"}'"""),
                (stove, "delete", """'{"status": "open", "cost": "40"}'""", "'null'::jsonb"),
                (lantern, "create", "NULL", """'{"status": "dropped"}'"""),
            ):
                conn.execute(
                    text(
                        "INSERT INTO change_log (id, budget_id, entity_type, entity_id, action,"
                        " source, before, after) VALUES (gen_random_uuid(), :b, 'wishlist_item',"
                        f" :i, :a, 'manual', {before}, {after})"
                    ),
                    {"b": budget_id, "i": entity_id, "a": action},
                )
            # What else the old wishlist left in the log: a colour change on
            # the derived tag, a rename of the keyed group, and the latest
            # wishlist-settings change (plus a JSON-null one, for the guard).
            legacy = {
                "tag": (derived, {"colour": "red"}, {"colour": "blue"}),
                "category_group": (
                    group,
                    {"name": "Wishes", "system_key": "wishlist"},
                    {"name": "Wishlist", "system_key": "wishlist"},
                ),
                "guide_state": (
                    budget_id,
                    {"_key": "wishlist", "_value": {"cooling_days": 7, "review_after_days": 90}},
                    {"_key": "wishlist", "_value": {"cooling_days": 14, "review_after_days": 90}},
                ),
            }
            for entity_type, (entity_id, before, after) in legacy.items():
                conn.execute(
                    insert(_t("change_log")).values(
                        budget_id=budget_id,
                        entity_type=entity_type,
                        entity_id=entity_id,
                        action="update",
                        before=before,
                        after=after,
                    )
                )
            conn.execute(
                text(
                    "INSERT INTO change_log (id, budget_id, entity_type, entity_id, action,"
                    " source, before, after) VALUES (gen_random_uuid(), :b, 'guide_state', :b,"
                    " 'update', 'manual', 'null'::jsonb,"
                    """ '{"_key": "wishlist", "_value": null}')"""
                ),
                {"b": budget_id},
            )
            # Records with no inverse any more: a project edit and a reorder.
            for entity_type, entity_id in (("wishlist_project", camping), ("wishlist", budget_id)):
                conn.execute(
                    insert(_t("change_log")).values(
                        budget_id=budget_id,
                        entity_type=entity_type,
                        entity_id=entity_id,
                        action="update" if entity_type == "wishlist_project" else "reorder",
                        before={"name": "Camping"},
                        after={"name": "Camping trip"},
                    )
                )

        _run_migrations(database)

        def assert_rebuilt():
            with engine.connect() as conn:
                statuses = dict(
                    _rows(
                        conn,
                        "SELECT id, status FROM wishlist_items WHERE budget_id = :b",
                        b=budget_id,
                    )
                )
                assert statuses[tent] == "wanted"
                # The cool-off's stored length: from the day added to its end.
                lengths = dict(
                    _rows(
                        conn,
                        "SELECT id, cooling_days FROM wishlist_items WHERE budget_id = :b",
                        b=budget_id,
                    )
                )
                assert (lengths[stove], lengths[tent]) == (14, None)
                assert statuses[bought] == "bought"
                assert statuses[dropped] == "let_go"
                assert _one(
                    conn, "SELECT bought_on FROM wishlist_items WHERE id = :i", i=bought
                ) == date(2026, 7, 2)
                assert _one(
                    conn, "SELECT let_go_on FROM wishlist_items WHERE id = :i", i=dropped
                ) == date(2026, 7, 9)
                assert _one(
                    conn, "SELECT price FROM wishlist_items WHERE id = :i", i=tent
                ) == Decimal("100")

                # Projects → tags: one per name, case-insensitively.
                assert [
                    n
                    for (n,) in _rows(
                        conn, "SELECT name FROM wishlist_tags WHERE budget_id = :b", b=budget_id
                    )
                ] == ["Camping"]
                tagged = {w for (w,) in _rows(conn, "SELECT wish_id FROM wishlist_item_tags")}
                assert tagged == {tent, stove, lantern}
                # The project's notes follow the item's own; its envelope
                # fills an item with none and never replaces one it had.
                assert (
                    _one(conn, "SELECT notes FROM wishlist_items WHERE id = :i", i=tent)
                    == "Two-person\n\nLake trip in August"
                )
                assert (
                    _one(conn, "SELECT notes FROM wishlist_items WHERE id = :i", i=stove)
                    == "Lake trip in August"
                )
                assert (
                    _one(conn, "SELECT category_id FROM wishlist_items WHERE id = :i", i=stove)
                    == camp_env
                )
                assert (
                    _one(conn, "SELECT category_id FROM wishlist_items WHERE id = :i", i=tent)
                    == tent_env
                )

                # One priority per owner among wanted items; the first pin
                # by the old queue order stays.
                pinned = {
                    i for (i,) in _rows(conn, "SELECT id FROM wishlist_items WHERE is_priority")
                }
                assert pinned == {tent, headphones, pan, bought}
                assert boots not in pinned

                # The owned envelope keeps its money and its goal.
                assert _one(
                    conn,
                    "SELECT assigned FROM budget_assignments WHERE category_id = :c",
                    c=tent_env,
                ) == Decimal("120")
                assert _rows(
                    conn,
                    "SELECT target_type, target_amount FROM category_targets"
                    " WHERE category_id = :c",
                    c=tent_env,
                ) == [("savings_balance", Decimal("300"))]
                assert (
                    _one(
                        conn,
                        "SELECT count(*) FROM categories WHERE id IN (:a, :c) AND NOT is_archived",
                        a=tent_env,
                        c=camp_env,
                    )
                    == 2
                )

                # The group stays, unkeyed; the derived tag is gone.
                assert _rows(
                    conn, "SELECT name, system_key FROM category_groups WHERE id = :g", g=group
                ) == [("Wishlist", None)]
                assert _rows(conn, "SELECT 1 FROM tags WHERE system_key = 'wishlist'") == []
                assert (
                    _rows(conn, "SELECT 1 FROM category_tags WHERE category_id = :c", c=tent_env)
                    == []
                )
                assert _one(
                    conn,
                    "SELECT value FROM guide_state WHERE budget_id = :b AND key = 'wishlist'",
                    b=budget_id,
                ) == {"cooling_days": 14}

        assert_rebuilt()
        with engine.connect() as conn:
            before, after = conn.execute(
                text("SELECT before, after FROM change_log WHERE entity_id = :i"), {"i": bought}
            ).one()
        assert before == {"status": "wanted", "price": "100.0000"}
        assert after == {"status": "bought", "bought_on": "2026-07-02", "price": "100.0000"}
        with engine.connect() as conn:
            snapshots = {
                entity_id: rest
                for entity_id, *rest in _rows(
                    conn,
                    "SELECT entity_id, before, after, jsonb_typeof(before), jsonb_typeof(after)"
                    " FROM change_log WHERE action IN ('create', 'delete')"
                    " AND entity_type = 'wishlist_item'",
                )
            }
        # Null sides are left exactly as they were (JSON null stays JSON
        # null, SQL NULL stays SQL NULL); the other side is rewritten.
        assert snapshots[dropped] == [None, {"status": "wanted", "price": "7"}, "null", "object"]
        assert snapshots[stove] == [{"status": "wanted", "price": "40"}, None, "object", "null"]
        assert snapshots[lantern] == [None, {"status": "let_go"}, None, "object"]

        with engine.connect() as conn:
            item_records = {
                entity_id: (before, after)
                for entity_id, before, after in _rows(
                    conn,
                    "SELECT entity_id, before, after FROM change_log"
                    " WHERE entity_type = 'wishlist_item' AND action = 'update'"
                    " AND entity_id IN (:t, :s, :b, :h)",
                    t=tent,
                    s=stove,
                    b=boots,
                    h=headphones,
                )
            }
        merged = "Two-person\n\nLake trip in August"
        assert item_records[tent] == (
            {"name": "Tent", "notes": merged},
            {"name": "Trailhead Outfitters tent", "notes": merged},
        ), "the latest record matches the item, so ⌘Z is not stale"
        assert item_records[stove] == (
            {"name": "Stove", "category_id": str(camp_env), "notes": "Lake trip in August"},
            {"name": "Camp stove", "category_id": str(camp_env), "notes": "Lake trip in August"},
        )
        assert item_records[boots] == (
            {"name": "Boot", "is_priority": False, "status": "wanted"},
            {"name": "Boots", "is_priority": False, "status": "wanted"},
        ), "the pin it lost is out of its records, so ⌘Z neither stalls nor re-pins it"
        assert headphones not in item_records, "a queue move alone is gone: undo would do nothing"
        with engine.connect() as conn:
            assert _rows(
                conn, "SELECT before, after FROM change_log WHERE entity_type = 'category_tags'"
            ) == [({"_tag_ids": [other_tag]}, {"_tag_ids": [other_tag]})], (
                "the deleted tag's id is out of the tag set, so undo compares clean"
            )

        # ⌘Z must not stop on what the migration took away.
        with engine.connect() as conn:
            assert _rows(conn, "SELECT 1 FROM change_log WHERE entity_type = 'tag'") == [], (
                "the deleted tag's own records go with it"
            )
            assert _rows(
                conn, "SELECT before, after FROM change_log WHERE entity_type = 'category_group'"
            ) == [
                (
                    {"name": "Wishes", "system_key": None},
                    {"name": "Wishlist", "system_key": None},
                )
            ], "undoing the rename must not key the group again"
            assert sorted(
                _rows(
                    conn,
                    "SELECT before, after FROM change_log WHERE entity_type = 'guide_state'",
                ),
                key=lambda r: r[0] is None,
            ) == [
                (
                    {"_key": "wishlist", "_value": {"cooling_days": 7}},
                    {"_key": "wishlist", "_value": {"cooling_days": 14}},
                ),
                (None, {"_key": "wishlist", "_value": None}),
            ], "the latest record's after matches the stored value, so undo is not stale"
            assert _one(
                conn,
                "SELECT value FROM guide_state WHERE budget_id = :b AND key = 'wishlist'",
                b=budget_id,
            ) == {"cooling_days": 14}
        with engine.connect() as conn:
            assert (
                _rows(
                    conn,
                    "SELECT 1 FROM change_log"
                    " WHERE entity_type IN ('wishlist_project', 'wishlist')",
                )
                == []
            ), "nothing ⌘Z would stop on"

        # A second Jane pin cannot be made now.
        with engine.connect() as conn:
            failed = False
            try:
                conn.execute(
                    text("UPDATE wishlist_items SET is_priority = true WHERE id = :i"),
                    {"i": boots},
                )
            except Exception:
                failed = True
            assert failed, "the index holds one priority per owner"

        _run_migrations(database, BEFORE, command="downgrade")
        with engine.connect() as conn:
            assert _one(conn, "SELECT status FROM wishlist_items WHERE id = :i", i=bought) == "done"
            assert _one(conn, "SELECT count(*) FROM wishlist_projects") == 1
            assert json.loads(
                json.dumps(
                    _one(conn, "SELECT after FROM change_log WHERE entity_id = :i", i=bought)
                )
            ) == {"status": "done", "done_at": "2026-07-02", "cost": "100.0000"}

        _run_migrations(database)
        with engine.connect() as conn:
            assert _one(conn, "SELECT count(*) FROM wishlist_tags") == 1
            assert _one(conn, "SELECT count(*) FROM wishlist_item_tags") == 3
    finally:
        engine.dispose()
