"""Wishlist: why a wish is being waited on.

A wish had notes about the thing and a cooling-off date, and nowhere to say
why the pause — which is the part worth reading when the urge comes back, and
the part the assistant needs to remind someone of their own reasoning.

Nullable: existing wishes have no reason on record, and none is required.

Revision ID: c8e1a3f5b927
Revises: b7d2f0a94c16
"""

import sqlalchemy as sa
from alembic import op

revision = "c8e1a3f5b927"
down_revision = "b7d2f0a94c16"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("wishlist_items", sa.Column("wait_reason", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("wishlist_items", "wait_reason")
