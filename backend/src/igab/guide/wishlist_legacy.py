"""A budget snapshot from before the wishlist rebuild, read as the rebuild.

Migration a9e3c5d17f42 reshaped every live wishlist; a file exported before
it still carries the old rows, and importing them as they are would book an
`open` status nothing reads, lose every price (`cost` is gone) and — with two
pins for one person — fail the restore outright on the one-priority index.

This is the migration's mapping, applied to a file's raw rows. It exists
twice by necessity: a migration is frozen once released and cannot import
application code that will go on changing. `test_wishlist_rebuild_migration`
and `test_wishlist_legacy` hold the two to the same cases.
"""

from collections.abc import Mapping, Sequence
from datetime import UTC, date, datetime
from typing import Any

from igab.guide.wishlist import WISH_TAG_MAX, cooling_length

#: The revision that rebuilt the wishlist. A file older than this is legacy.
WISHLIST_REBUILD_REVISION = "a9e3c5d17f42"

STATUS_MAP = {"open": "wanted", "done": "bought", "dropped": "let_go"}
RENAMED = {"cost": "price", "done_at": "bought_on", "dropped_at": "let_go_on"}


def _tag_name(project: Mapping[str, Any]) -> str:
    return str(project.get("name") or "").strip()[:WISH_TAG_MAX]


def _day(value: Any) -> date | None:
    if value is None:
        return None
    return date.fromisoformat(str(value)[:10])


def _cooling_days(raw: Mapping[str, Any]) -> int | None:
    """The stored length the migration backfills: from the day the item was
    added (or, on a row older than that column, the UTC date it was made —
    as the migration reads it) to the end of its cool-off."""
    until = _day(raw.get("cooling_until"))
    if until is None:
        return None
    added = _day(raw.get("added_on"))
    if added is None:
        made = datetime.fromisoformat(str(raw["created_at"]))
        added = (made if made.tzinfo is None else made.astimezone(UTC)).date()
    return cooling_length(added, until)


def legacy_wishlist(
    items: Sequence[Mapping[str, Any]], projects: Sequence[Mapping[str, Any]]
) -> tuple[list[dict[str, Any]], list[tuple[str, list[str]]]]:
    """Old item rows → new ones, and old projects → tags.

    Returns the items (renamed columns, mapped status, the cool-off's stored
    length, a live project's notes
    appended and its envelope filling an item with none, one pin per owner
    among wanted items — the first by the old queue order) and the tags, as
    (name, [old item ids]) — projects whose names agree case-insensitively
    share one, spelled as the first in the old order spelled it.
    """
    live = {
        str(p["id"]): p
        for p in sorted(
            projects,
            key=lambda p: (p.get("sort_order") or 0, str(p.get("created_at")), str(p["id"])),
        )
        if not p.get("is_deleted")
    }

    rows: list[dict[str, Any]] = []
    for raw in items:
        row = {RENAMED.get(k, k): v for k, v in raw.items()}
        row["status"] = STATUS_MAP.get(str(row.get("status")), row.get("status"))
        row["cooling_days"] = _cooling_days(raw)
        project = live.get(str(raw.get("project_id")))
        if project is not None:
            extra = (project.get("notes") or "").strip()
            if extra:
                own = row.get("notes")
                row["notes"] = extra if not (own or "").strip() else f"{own}\n\n{extra}"
            if row.get("category_id") is None:
                row["category_id"] = project.get("category_id")
        rows.append(row)

    queue = sorted(
        (
            r
            for r in rows
            if r.get("is_priority") and r["status"] == "wanted" and not r.get("is_deleted")
        ),
        key=lambda r: (r.get("priority") or 0, str(r.get("created_at")), str(r["id"])),
    )
    pinned: set[str] = set()
    for row in queue:
        owner = str(row.get("owner_user_id"))
        if owner in pinned:
            row["is_priority"] = False
        pinned.add(owner)

    tags: dict[str, tuple[str, list[str]]] = {}
    for project_id, project in live.items():
        name = _tag_name(project)
        if not name:
            continue
        members = [str(r["id"]) for r in items if str(r.get("project_id")) == project_id]
        _, existing = tags.setdefault(name.lower(), (name, []))
        existing.extend(members)
    return rows, list(tags.values())
