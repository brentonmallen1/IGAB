"""The wishlist stops owning envelopes: wanted, then bought or let go.

The wishlist was built around the budget — every wish owned an envelope and a
savings goal, sat in a funding queue and belonged to a project, and a derived
`wishlist` tag sat on the envelopes. It is rebuilt to curb impulse spending
instead: an item only NAMES the envelope it would come out of, read-only.

**Existing envelopes are left alone.** They become ordinary envelopes; their
money, their goals and the Wishlist group stay exactly where they are, and
each item keeps pointing at its envelope as the one it would come out of.

`wishlist_items`:

- `cost` → `price`; `done_at` → `bought_on`; `dropped_at` → `let_go_on`.
- `status` open | done | dropped → wanted | bought | let_go.
- New: `vendor`, `paid`, `let_go_reason`, `picture_path`, `check_cadence`
  (off), `next_check_on`, `mark_kind` (none), `mark_value`, `mark_from`,
  `last_check_error`; and `cooling_days`, the cool-off's
  stored length, backfilled as `cooling_until` − `added_on` (none without a
  cool-off) so put back can restart it without the length growing.
- Dropped: `owns_envelope`, `project_id`, `priority`, `last_affirmed_at`,
  `affirmed_on`.
- One priority per owner (the household counting as an owner), among items
  still wanted: each owner keeps its FIRST pin by the old queue order
  (`priority`, then when added), the rest are cleared — before the partial
  unique index `uq_wishlist_priority_per_owner` is built.

Projects become tags (`wishlist_tags`, `wishlist_item_tags`): each live
project is a tag on its items (projects whose names agree case-insensitively
share one), its notes are appended to each item's notes, and an item with no
envelope of its own takes its project's. Then `wishlist_projects` goes.

`wishlist_mark_seen` is new: when each person last opened an item, so the
menu dot clears for the person who opened it and nobody else.

Also taken out: the `wishlist` key on its category group (the group stays, as
an ordinary group), the derived `wishlist` category tag and its memberships,
and the `review_after_days` setting. Change-log snapshots of items are
rewritten to the new field names and statuses, so ⌘Z still reads them;
change-log records of projects, of the queue order and of the derived tag,
which no longer have an inverse, are deleted (the downgrade does not bring
them back). The group's and the settings' records lose the key and the
setting too, so undoing them cannot put either back, and tag-set records
lose the derived tag's id. An item's records take the notes, envelope and
cleared pin the item itself took, so the latest one still matches it; a
record left the same on both sides (an affirm, a queue move) goes.

Snapshots that are not objects (SQL NULL, and the JSON `null` of a create's
`before`) are left alone. v2026.12.3 shipped without that guard and failed to
start on a real install: "cannot delete from scalar". The upgrade runs in one
transaction, so that failure left the database as it was.

Revision ID: a9e3c5d17f42
Revises: e4b7c1a9d256
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "a9e3c5d17f42"
down_revision: str | Sequence[str] | None = "e4b7c1a9d256"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: What the partial index coalesces a household item's owner to.
NIL_UUID = "00000000-0000-0000-0000-000000000000"


def _trim(sql: str) -> str:
    """Whitespace off both ends, as `str.strip()` takes it in
    `guide.wishlist_legacy` (the same mapping for snapshot files). `btrim`
    takes only spaces, so "Garden\\t" made two tags here and one there."""
    return rf"regexp_replace({sql}, '^\s+|\s+$', '', 'g')"


#: Old status → new, and back.
STATUS_UP = {"open": "wanted", "done": "bought", "dropped": "let_go"}
STATUS_DOWN = {new: old for old, new in STATUS_UP.items()}


def _status_case(column: str, mapping: dict[str, str]) -> str:
    whens = " ".join(f"WHEN '{old}' THEN '{new}'" for old, new in mapping.items())
    return f"CASE {column} {whens} ELSE {column} END"


def _snapshot_sql(renames: dict[str, str], dropped: Sequence[str], mapping: dict[str, str]) -> str:
    """A jsonb expression over `s` rewriting one change-log snapshot: keys
    renamed (kept only where the old one was present), keys dropped, the
    status mapped. Anything that is not an object is left as it is: SQL
    NULL, and the JSON `null` a create's `before` holds (the column stores
    None as JSON null), which `-` refuses with "cannot delete from scalar"."""
    gone = " - ".join(f"'{k}'" for k in [*renames, *dropped, "status"])
    renamed = " || ".join(
        f"CASE WHEN s ? '{old}' THEN jsonb_build_object('{new}', s -> '{old}')"
        " ELSE '{}'::jsonb END"
        for old, new in renames.items()
    )
    status = (
        "CASE WHEN s ? 'status' THEN jsonb_build_object('status', "
        + _status_case("(s ->> 'status')", mapping)
        + ") ELSE '{}'::jsonb END"
    )
    return (
        "CASE WHEN jsonb_typeof(s) IS DISTINCT FROM 'object' THEN s"
        f" ELSE (s - {gone}) || {renamed} || {status} END"
    )


def _rewrite_change_log(renames: dict[str, str], dropped: Sequence[str], mapping: dict[str, str]):
    expr = _snapshot_sql(renames, dropped, mapping)
    for side in ("before", "after"):
        op.execute(
            f"UPDATE change_log SET {side} = (SELECT {expr} FROM (SELECT {side} AS s) AS t)"
            " WHERE entity_type = 'wishlist_item'"
        )


def _carry_projects_into_items() -> None:
    """A live project's notes and envelope onto its items, and onto their
    undo records."""
    # A project's notes travel to each of its items, after the item's own.
    extra = _trim("p.notes")
    op.execute(
        f"""
        UPDATE wishlist_items i
           SET notes = CASE
                 WHEN i.notes IS NULL OR {_trim("i.notes")} = '' THEN {extra}
                 ELSE i.notes || E'\\n\\n' || {extra}
               END
          FROM wishlist_projects p
         WHERE p.id = i.project_id AND NOT p.is_deleted
           AND p.notes IS NOT NULL AND {extra} <> ''
        """
    )
    # An item with no envelope of its own takes its project's.
    op.execute(
        """
        UPDATE wishlist_items i
           SET category_id = p.category_id
          FROM wishlist_projects p
         WHERE p.id = i.project_id AND NOT p.is_deleted
           AND i.category_id IS NULL AND p.category_id IS NOT NULL
        """
    )
    # The item's undo records take the same two changes from the project
    # they name, or the latest one reads "edited since" and ⌘Z stops on it,
    # and undoing an old delete would write the pre-migration notes and
    # envelope back over these.
    for side in ("before", "after"):
        own = f"(c.{side} ->> 'notes')"
        op.execute(
            f"""
            UPDATE change_log c
               SET {side} = c.{side}
                 || CASE WHEN c.{side} ? 'notes' AND p.notes IS NOT NULL AND {extra} <> ''
                    THEN jsonb_build_object('notes', CASE
                           WHEN {own} IS NULL OR {_trim(own)} = '' THEN {extra}
                           ELSE {own} || E'\\n\\n' || {extra}
                         END)
                    ELSE '{{}}'::jsonb END
                 || CASE WHEN c.{side} ? 'category_id' AND c.{side} ->> 'category_id' IS NULL
                          AND p.category_id IS NOT NULL
                    THEN jsonb_build_object('category_id', p.category_id::text)
                    ELSE '{{}}'::jsonb END
              FROM wishlist_projects p
             WHERE c.entity_type = 'wishlist_item' AND jsonb_typeof(c.{side}) = 'object'
               AND c.{side} ->> 'project_id' = p.id::text AND NOT p.is_deleted
            """
        )


def _one_priority_per_owner() -> None:
    """Each owner keeps its first pin among items still wanted, by the old
    queue order; then the index that holds it to one."""
    # Each owner's first pin by the old queue order stays; the rest clear.
    op.execute(
        f"""
        CREATE TEMP TABLE wishlist_unpinned ON COMMIT DROP AS
        SELECT id FROM (
          SELECT id, row_number() OVER (
                   PARTITION BY budget_id, coalesce(owner_user_id, '{NIL_UUID}'::uuid)
                   ORDER BY priority, created_at, id
                 ) AS n
            FROM wishlist_items
           WHERE is_priority AND status = 'wanted' AND NOT is_deleted
        ) ranked
        WHERE n > 1
        """
    )
    op.execute(
        "UPDATE wishlist_items SET is_priority = false"
        " WHERE id IN (SELECT id FROM wishlist_unpinned)"
    )
    # Its undo records lose the pin too, for the reason the notes' records
    # follow them; undo would also refuse a second priority on restore.
    for side in ("before", "after"):
        op.execute(
            f"UPDATE change_log SET {side} = jsonb_set({side}, '{{is_priority}}', 'false')"
            f" WHERE entity_type = 'wishlist_item' AND jsonb_typeof({side}) = 'object'"
            f" AND {side} ->> 'is_priority' = 'true'"
            " AND entity_id IN (SELECT id FROM wishlist_unpinned)"
        )
    op.execute("DROP TABLE wishlist_unpinned")
    op.execute(
        "CREATE UNIQUE INDEX uq_wishlist_priority_per_owner ON wishlist_items"
        f" (budget_id, coalesce(owner_user_id, '{NIL_UUID}'::uuid))"
        " WHERE is_priority AND status = 'wanted' AND NOT is_deleted"
    )


def _retire_from_the_budget() -> None:
    """The group key, the derived tag and the retired setting, with the
    undo records that would put them back or stop on them."""
    # The group stays, an ordinary group now; only its key goes. Its undo
    # records lose the key too: undoing a rename or a reorder writes the
    # whole snapshot back, and a keyed group can be neither deleted nor
    # renamed (category_service.delete_group).
    op.execute("UPDATE category_groups SET system_key = NULL WHERE system_key = 'wishlist'")
    for side in ("before", "after"):
        op.execute(
            f"UPDATE change_log SET {side} = jsonb_set({side}, '{{system_key}}', 'null')"
            f" WHERE entity_type = 'category_group' AND jsonb_typeof({side}) = 'object'"
            f" AND {side} ->> 'system_key' = 'wishlist'"
        )
    # The derived tag: its memberships cascade (category, payee, filter).
    # Records of the tag itself (its colour could be changed) would leave ⌘Z
    # stuck on "The affected item no longer exists", so they go with it;
    # membership records name tags by id and skip the ones that are gone.
    op.execute(
        "DELETE FROM change_log WHERE entity_type = 'tag'"
        " AND entity_id IN (SELECT id FROM tags WHERE system_key = 'wishlist')"
    )
    # Tag-set records (a category's, a payee's, a filter's) name it by id in
    # `_tag_ids`, and undo compares that list with the set as it stands
    # before restoring anything: with the id left in, "The tags have changed
    # since this change". The category inspector sent the whole set, the
    # derived tag included, so these exist wherever a tagged envelope was.
    gone = "(SELECT id::text FROM tags WHERE system_key = 'wishlist')"
    for side in ("before", "after"):
        ids = (
            f"(CASE WHEN jsonb_typeof({side} -> '_tag_ids') = 'array'"
            f" THEN {side} -> '_tag_ids' ELSE '[]'::jsonb END)"
        )
        op.execute(
            f"""
            UPDATE change_log
               SET {side} = jsonb_set({side}, '{{_tag_ids}}', coalesce(
                     (SELECT jsonb_agg(e ORDER BY o)
                        FROM jsonb_array_elements({ids}) WITH ORDINALITY AS a(e, o)
                       WHERE (e #>> '{{}}') NOT IN {gone}),
                     '[]'::jsonb))
             WHERE jsonb_typeof({side}) = 'object'
               AND EXISTS (SELECT 1 FROM jsonb_array_elements_text({ids}) AS t(id)
                            WHERE t.id IN {gone})
            """
        )
    op.execute("DELETE FROM tags WHERE system_key = 'wishlist'")
    op.execute(
        "UPDATE guide_state SET value = value - 'review_after_days'"
        " WHERE key = 'wishlist' AND jsonb_typeof(value) = 'object'"
    )
    # And from its undo records, or the latest one reads "The setting has
    # changed since this change": undo compares the stored value whole.
    for side in ("before", "after"):
        op.execute(
            f"UPDATE change_log SET {side} = jsonb_set({side}, '{{_value}}',"
            f" ({side} -> '_value') - 'review_after_days')"
            f" WHERE entity_type = 'guide_state' AND jsonb_typeof({side}) = 'object'"
            f" AND {side} ->> '_key' = 'wishlist'"
            f" AND jsonb_typeof({side} -> '_value') = 'object'"
        )


def _settle_change_log() -> None:
    """Item records in the new names; records with no inverse any more go."""
    _rewrite_change_log(
        {"cost": "price", "done_at": "bought_on", "dropped_at": "let_go_on"},
        ("project_id", "owns_envelope", "priority", "last_affirmed_at", "affirmed_on"),
        STATUS_UP,
    )
    # Projects and the queue order have no inverse any more: a live record
    # of either at the top of the log would stop ⌘Z there for good
    # ("Unknown entity type"). Their history goes with them.
    op.execute("DELETE FROM change_log WHERE entity_type IN ('wishlist_project', 'wishlist')")
    # A record that only moved what is gone (an affirm, a queue move, a
    # project change) now says the same on both sides: ⌘Z on it would report
    # an undo and change nothing.
    op.execute(
        "DELETE FROM change_log WHERE entity_type = 'wishlist_item' AND action = 'update'"
        " AND before IS NOT DISTINCT FROM after"
    )


def upgrade() -> None:
    op.create_table(
        "wishlist_tags",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "budget_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("budgets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(60), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index("ix_wishlist_tags_budget_id", "wishlist_tags", ["budget_id"])
    op.execute(
        "CREATE UNIQUE INDEX uq_wishlist_tag_budget_name_live"
        " ON wishlist_tags (budget_id, lower(name)) WHERE NOT is_deleted"
    )
    op.create_table(
        "wishlist_item_tags",
        sa.Column(
            "wish_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_items.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "tag_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_tags.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    op.create_index("ix_wishlist_item_tags_tag_id", "wishlist_item_tags", ["tag_id"])
    op.create_table(
        "wishlist_mark_seen",
        sa.Column(
            "wish_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_items.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("seen_at", sa.DateTime(timezone=True), nullable=False),
    )

    # ── the item's new shape ──
    op.alter_column("wishlist_items", "cost", new_column_name="price")
    op.alter_column("wishlist_items", "done_at", new_column_name="bought_on")
    op.alter_column("wishlist_items", "dropped_at", new_column_name="let_go_on")
    op.add_column("wishlist_items", sa.Column("vendor", sa.String(120), nullable=True))
    op.add_column("wishlist_items", sa.Column("paid", sa.Numeric(19, 4), nullable=True))
    op.add_column("wishlist_items", sa.Column("let_go_reason", sa.Text(), nullable=True))
    op.add_column("wishlist_items", sa.Column("picture_path", sa.Text(), nullable=True))
    op.add_column(
        "wishlist_items",
        sa.Column("check_cadence", sa.String(10), nullable=False, server_default="off"),
    )
    op.add_column("wishlist_items", sa.Column("next_check_on", sa.Date(), nullable=True))
    op.add_column(
        "wishlist_items",
        sa.Column("mark_kind", sa.String(20), nullable=False, server_default="none"),
    )
    op.add_column("wishlist_items", sa.Column("mark_value", sa.Numeric(19, 4), nullable=True))
    op.add_column("wishlist_items", sa.Column("mark_from", sa.Numeric(19, 4), nullable=True))
    op.add_column("wishlist_items", sa.Column("last_check_error", sa.Text(), nullable=True))
    op.add_column("wishlist_items", sa.Column("cooling_days", sa.Integer(), nullable=True))
    # Before put back existed, every cool-off counted from the day the item
    # was added, so the dates still say its length.
    op.execute(
        """
        UPDATE wishlist_items
           SET cooling_days = GREATEST(
                 0, cooling_until - coalesce(added_on, (created_at AT TIME ZONE 'UTC')::date)
               )
         WHERE cooling_until IS NOT NULL
        """
    )
    # The models carry these defaults on the Python side; the server
    # defaults only filled the rows that already existed.
    op.alter_column("wishlist_items", "check_cadence", server_default=None)
    op.alter_column("wishlist_items", "mark_kind", server_default=None)
    op.execute(f"UPDATE wishlist_items SET status = {_status_case('status', STATUS_UP)}")

    # ── projects become tags ──
    # One tag per distinct live project name in a budget, case-insensitively
    # (the tag index is), cut to a tag's length, spelled as the first such
    # project in the old order spelled it.
    op.execute(
        """
        INSERT INTO wishlist_tags (id, budget_id, name)
        SELECT gen_random_uuid(), budget_id, name
          FROM (
            SELECT DISTINCT ON (budget_id, lower(left({name}, 60)))
                   budget_id, left({name}, 60) AS name
              FROM wishlist_projects
             WHERE NOT is_deleted AND {name} <> ''
             ORDER BY budget_id, lower(left({name}, 60)), sort_order, created_at, id
          ) first
        """.format(name=_trim("name"))
    )
    op.execute(
        """
        INSERT INTO wishlist_item_tags (wish_id, tag_id)
        SELECT DISTINCT i.id, t.id
          FROM wishlist_items i
          JOIN wishlist_projects p ON p.id = i.project_id AND NOT p.is_deleted
          JOIN wishlist_tags t
            ON t.budget_id = p.budget_id
           AND lower(t.name) = lower(left({name}, 60))
        """.format(name=_trim("p.name"))
    )
    _carry_projects_into_items()

    _one_priority_per_owner()

    op.drop_index("ix_wishlist_items_project_id", table_name="wishlist_items")
    for column in ("project_id", "owns_envelope", "priority", "last_affirmed_at", "affirmed_on"):
        op.drop_column("wishlist_items", column)
    op.drop_index("ix_wishlist_projects_category_id", table_name="wishlist_projects")
    op.drop_index("ix_wishlist_projects_budget_id", table_name="wishlist_projects")
    op.drop_table("wishlist_projects")

    _retire_from_the_budget()
    _settle_change_log()


def downgrade() -> None:
    """Back to projects, queues and owned envelopes — LOSSY, by necessity.

    - Tags become projects, one per tag; an item with several tags joins the
      first by name. Notes the upgrade appended from a project are NOT taken
      back out, and the envelope an item inherited from its project stays on
      the item.
    - `owns_envelope` comes back false for every item (which envelopes the
      wishlist made is not recorded anywhere now); `priority` is renumbered
      from when items were added; affirmations are gone.
    - Everything the rebuild added is dropped: vendor, paid, the let-go
      reason, pictures, price watch, marks and the stored cool-off length.
    - The `wishlist` group key and derived tag are not restored. The old
      service re-seeds both on its first read.
    """
    op.execute(f"UPDATE wishlist_items SET status = {_status_case('status', STATUS_DOWN)}")
    op.execute("DROP INDEX uq_wishlist_priority_per_owner")

    op.create_table(
        "wishlist_projects",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "budget_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("budgets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column(
            "category_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("categories.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("sort_order", sa.Integer(), nullable=False),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index("ix_wishlist_projects_budget_id", "wishlist_projects", ["budget_id"])
    op.create_index("ix_wishlist_projects_category_id", "wishlist_projects", ["category_id"])
    op.execute(
        """
        INSERT INTO wishlist_projects (id, budget_id, name, sort_order)
        SELECT id, budget_id, name,
               row_number() OVER (PARTITION BY budget_id ORDER BY lower(name), id) - 1
          FROM wishlist_tags WHERE NOT is_deleted
        """
    )

    op.add_column(
        "wishlist_items",
        sa.Column(
            "project_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_projects.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_wishlist_items_project_id", "wishlist_items", ["project_id"])
    op.add_column(
        "wishlist_items",
        sa.Column("owns_envelope", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "wishlist_items",
        sa.Column("priority", sa.Integer(), nullable=False, server_default="0"),
    )
    op.add_column(
        "wishlist_items",
        sa.Column("last_affirmed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("wishlist_items", sa.Column("affirmed_on", sa.Date(), nullable=True))
    op.alter_column("wishlist_items", "owns_envelope", server_default=None)
    op.alter_column("wishlist_items", "priority", server_default=None)
    op.execute(
        """
        UPDATE wishlist_items i SET project_id = first.tag_id
          FROM (
            SELECT DISTINCT ON (it.wish_id) it.wish_id, it.tag_id
              FROM wishlist_item_tags it
              JOIN wishlist_tags t ON t.id = it.tag_id AND NOT t.is_deleted
             ORDER BY it.wish_id, lower(t.name), t.id
          ) first
         WHERE first.wish_id = i.id
        """
    )
    op.execute(
        """
        UPDATE wishlist_items i SET priority = ranked.n
          FROM (
            SELECT id, row_number() OVER (
                     PARTITION BY budget_id ORDER BY created_at, id
                   ) - 1 AS n
              FROM wishlist_items
          ) ranked
         WHERE ranked.id = i.id
        """
    )

    for column in (
        "vendor",
        "paid",
        "let_go_reason",
        "picture_path",
        "check_cadence",
        "next_check_on",
        "mark_kind",
        "mark_value",
        "mark_from",
        "last_check_error",
        "cooling_days",
    ):
        op.drop_column("wishlist_items", column)
    op.alter_column("wishlist_items", "let_go_on", new_column_name="dropped_at")
    op.alter_column("wishlist_items", "bought_on", new_column_name="done_at")
    op.alter_column("wishlist_items", "price", new_column_name="cost")

    op.drop_table("wishlist_mark_seen")
    op.drop_index("ix_wishlist_item_tags_tag_id", table_name="wishlist_item_tags")
    op.drop_table("wishlist_item_tags")
    op.execute("DROP INDEX uq_wishlist_tag_budget_name_live")
    op.drop_index("ix_wishlist_tags_budget_id", table_name="wishlist_tags")
    op.drop_table("wishlist_tags")

    _rewrite_change_log(
        {"price": "cost", "bought_on": "done_at", "let_go_on": "dropped_at"},
        (
            "vendor",
            "paid",
            "let_go_reason",
            "picture_path",
            "check_cadence",
            "mark_kind",
            "mark_value",
            "mark_from",
            "cooling_days",
        ),
        STATUS_DOWN,
    )
