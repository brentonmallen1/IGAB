"""`legacy_wishlist`: an old snapshot's rows, read the way migration
a9e3c5d17f42 rewrote live wishlists. The cases mirror
`test_wishlist_rebuild_migration`."""

from igab.guide.wishlist_legacy import legacy_wishlist

JANE = "11111111-1111-1111-1111-111111111111"
SAM = "22222222-2222-2222-2222-222222222222"
TENT_ENV = "33333333-3333-3333-3333-333333333333"
CAMP_ENV = "44444444-4444-4444-4444-444444444444"


def _project(pid, name, order, **extra):
    return {"id": pid, "name": name, "sort_order": order, "is_deleted": False, **extra}


def _item(iid, name, priority, **extra):
    return {
        "id": iid,
        "name": name,
        "cost": "100.0000",
        "priority": priority,
        "status": "open",
        "is_priority": False,
        "is_deleted": False,
        "owner_user_id": None,
        "project_id": None,
        "category_id": None,
        "notes": None,
        "created_at": f"2026-06-01T00:00:0{priority}+00:00",
        **extra,
    }


PROJECTS = [
    # Trimmed as the migration trims: tabs and newlines too, not only spaces.
    _project("p1", "Camping", 0, notes="Lake trip in August\n", category_id=CAMP_ENV),
    _project("p2", "camping\t", 1),
    _project("p3", "Kitchen", 2, is_deleted=True, notes="never seen"),
]
ITEMS = [
    _item(
        "tent",
        "Trailhead Outfitters tent",
        0,
        project_id="p1",
        category_id=TENT_ENV,
        notes="Two-person",
        is_priority=True,
        owner_user_id=JANE,
    ),
    _item("stove", "Camp stove", 1, project_id="p1"),
    _item("lantern", "Lantern", 2, project_id="p2"),
    _item("boots", "Boots", 3, is_priority=True, owner_user_id=JANE),
    _item("phones", "Bytewise headphones", 4, is_priority=True, owner_user_id=SAM),
    _item("pan", "Copperpot Kitchen pan", 5, is_priority=True),
    _item(
        "lamp",
        "Desk lamp",
        6,
        status="done",
        done_at="2026-07-02",
        is_priority=True,
        owner_user_id=JANE,
    ),
    _item("kayak", "Kayak", 7, status="dropped", dropped_at="2026-07-09", project_id="p3"),
]


def _by_id():
    rows, tags = legacy_wishlist(ITEMS, PROJECTS)
    return {r["id"]: r for r in rows}, tags


def test_statuses_and_renamed_columns():
    rows, _ = _by_id()
    assert rows["tent"]["status"] == "wanted"
    assert rows["lamp"]["status"] == "bought"
    assert rows["lamp"]["bought_on"] == "2026-07-02"
    assert rows["kayak"]["status"] == "let_go"
    assert rows["kayak"]["let_go_on"] == "2026-07-09"
    assert rows["tent"]["price"] == "100.0000"
    assert not {"cost", "done_at", "dropped_at"} & set(rows["lamp"])


def test_projects_with_one_name_share_a_tag_and_deleted_ones_make_none():
    _, tags = _by_id()
    assert tags == [("Camping", ["tent", "stove", "lantern"])]


def test_project_notes_follow_the_items_own_and_envelope_fills_only_a_gap():
    rows, _ = _by_id()
    assert rows["tent"]["notes"] == "Two-person\n\nLake trip in August"
    assert rows["stove"]["notes"] == "Lake trip in August"
    assert rows["stove"]["category_id"] == CAMP_ENV
    assert rows["tent"]["category_id"] == TENT_ENV, "an item's own envelope is never replaced"
    assert rows["kayak"]["notes"] is None, "a deleted project's notes are not carried"


def test_one_pin_per_owner_first_in_the_old_queue():
    rows, _ = _by_id()
    pinned = {i for i, r in rows.items() if r["is_priority"]}
    # Jane's tent beats her boots; Sam and the household keep theirs; a pin
    # on something bought never collides with anything.
    assert pinned == {"tent", "phones", "pan", "lamp"}


def test_queue_order_not_file_order_decides_the_pin():
    later_first = [
        _item("b", "Boots", 9, is_priority=True, owner_user_id=JANE),
        _item("a", "Tent", 2, is_priority=True, owner_user_id=JANE),
    ]
    rows, _ = legacy_wishlist(later_first, [])
    assert {r["id"]: r["is_priority"] for r in rows} == {"b": False, "a": True}


def test_a_deleted_pin_does_not_take_the_owners_slot():
    rows, _ = legacy_wishlist(
        [
            _item("gone", "Old", 0, is_priority=True, is_deleted=True),
            _item("live", "New", 1, is_priority=True),
        ],
        [],
    )
    assert {r["id"]: r["is_priority"] for r in rows}["live"] is True


def test_no_projects_no_tags():
    rows, tags = legacy_wishlist([_item("x", "Thing", 0)], [])
    assert tags == []
    assert rows[0]["status"] == "wanted"


def test_the_cool_off_length_is_stored_as_the_migration_backfills_it():
    rows, _ = legacy_wishlist(
        [
            _item("dated", "Tent", 0, added_on="2026-06-01", cooling_until="2026-06-15"),
            # Older than `added_on`: the UTC date it was made, as the
            # migration reads `created_at AT TIME ZONE 'UTC'`.
            _item(
                "undated",
                "Stove",
                1,
                created_at="2026-06-01T23:30:00-05:00",
                cooling_until="2026-06-15",
            ),
            _item("backwards", "Lamp", 2, added_on="2026-06-20", cooling_until="2026-06-15"),
            _item("none", "Kayak", 3, added_on="2026-06-01", cooling_until=None),
        ],
        [],
    )
    assert {r["id"]: r["cooling_days"] for r in rows} == {
        "dated": 14,
        "undated": 13,
        "backwards": 0,
        "none": None,
    }
