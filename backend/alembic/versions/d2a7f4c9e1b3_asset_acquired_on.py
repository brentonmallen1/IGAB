"""When an asset was bought: `assets.acquired_on`.

A tracked house's estimate history reaches back ten years, often past the
day the household bought it. Net worth counts that history from this date
and never before it (`services/tracking_start.stated_values`). Nullable: an
asset with no date counts from its first value point, as every asset did.

Nothing existing changes, so nothing is backfilled — a tracked house's next
check fills the date from its last sale.

Revision ID: d2a7f4c9e1b3
Revises: c4e9a2f6b8d1
Create Date: 2026-12-10
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d2a7f4c9e1b3"
down_revision: str | Sequence[str] | None = "c4e9a2f6b8d1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("assets", sa.Column("acquired_on", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("assets", "acquired_on")
