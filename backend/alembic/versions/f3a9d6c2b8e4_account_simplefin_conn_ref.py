"""Remember which bridge institution serves each bank-linked account.

- `accounts.simplefin_conn_ref`: the feed's `conn_id` for the account, the id
  a `con.auth` error names. A one-account sync's feed carries only that
  account, so a lapse elsewhere could not be tied to its accounts without it.

Nullable and not backfilled: the next sync whose feed carries an account
fills it.

Revision ID: f3a9d6c2b8e4
Revises: e5b8c3d1f7a2
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "f3a9d6c2b8e4"
down_revision: str | Sequence[str] | None = "e5b8c3d1f7a2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("accounts", sa.Column("simplefin_conn_ref", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("accounts", "simplefin_conn_ref")
