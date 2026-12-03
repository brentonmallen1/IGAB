"""Wishes: whose wish it is.

A household shares one wishlist, and until now a wish said nothing about who
wanted it — the assistant could only guess from envelope names whether "my
wishes" meant the desk or the kayak. A wish now carries the person it belongs
to: whoever added it, unless they chose someone else or the household.

Nullable, and null is the household's: every wish added before this belongs
to everyone, which is what it always meant. A person who leaves the budget
leaves their wishes to the household rather than taking them along.

Revision ID: f6b8d0e2a571
Revises: e5a7c9d2b460
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "f6b8d0e2a571"
down_revision = "e5a7c9d2b460"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "wishlist_items",
        sa.Column(
            "owner_user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_wishlist_items_owner_user_id", "wishlist_items", ["owner_user_id"])


def downgrade() -> None:
    op.drop_index("ix_wishlist_items_owner_user_id", table_name="wishlist_items")
    op.drop_column("wishlist_items", "owner_user_id")
