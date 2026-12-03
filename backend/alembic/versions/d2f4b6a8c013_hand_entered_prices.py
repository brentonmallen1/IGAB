"""Readings: a price someone entered by hand, beside the ones pages stated.

A hand-entered price belongs to a wish, not to a link, so it works for a wish
with no link at all. It is a `page_snapshots` row like a page's reading, so
the price trail, the card, the table and the chat all see it, with:

- `source` "hand", `wish_id` set and the link columns empty;
- `note`: where it was seen ("in store"), optional;
- `seen_at`: the day the person chose.

Revision ID: d2f4b6a8c013
Revises: c9e1a3b5d702
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "d2f4b6a8c013"
down_revision = "c9e1a3b5d702"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "page_snapshots",
        sa.Column(
            "wish_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_items.id", ondelete="CASCADE"),
            nullable=True,
        ),
    )
    op.add_column("page_snapshots", sa.Column("note", sa.Text(), nullable=True))
    for column in ("url", "link_key", "final_url", "via"):
        op.alter_column("page_snapshots", column, nullable=True)
    op.create_check_constraint(
        "ck_page_snapshots_hand_or_link",
        "page_snapshots",
        "(source = 'hand' AND wish_id IS NOT NULL AND link_key IS NULL)"
        " OR (source <> 'hand' AND wish_id IS NULL AND link_key IS NOT NULL"
        " AND url IS NOT NULL AND final_url IS NOT NULL AND via IS NOT NULL)",
    )
    op.create_index("ix_page_snapshots_wish", "page_snapshots", ["wish_id"])


def downgrade() -> None:
    op.execute("DELETE FROM page_snapshots WHERE source = 'hand'")
    op.drop_index("ix_page_snapshots_wish", table_name="page_snapshots")
    op.drop_constraint("ck_page_snapshots_hand_or_link", "page_snapshots", type_="check")
    for column in ("url", "link_key", "final_url", "via"):
        op.alter_column("page_snapshots", column, nullable=False)
    op.drop_column("page_snapshots", "note")
    op.drop_column("page_snapshots", "wish_id")
