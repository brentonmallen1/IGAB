"""Cars' estimated values read from CarAPI.

- `vehicle_valuation_settings`: a budget's key (encrypted), cadence, and the
  account's last-seen allowance. One row per budget.
- `vehicle_profiles`: a car's make, model, year and odometer — typed, or
  decoded from its VIN with its fuel and the decode's facts — its tracking
  switch, and when it is next due. One row per asset.

The readings go in `asset_valuations` beside a house's, one series per
figure CarAPI gives. Nothing existing changes, so nothing is backfilled.

Revision ID: e5b8c3d1f7a2
Revises: d2a7f4c9e1b3
Create Date: 2026-12-10
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "e5b8c3d1f7a2"
down_revision: str | Sequence[str] | None = "d2a7f4c9e1b3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _stamps() -> list[sa.Column]:
    return [
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "vehicle_valuation_settings",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "budget_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("budgets.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("api_key_encrypted", sa.Text()),
        sa.Column("cadence", sa.String(10), nullable=False, server_default="monthly"),
        sa.Column("credits_remaining", sa.Integer()),
        sa.Column("credits_renew_at", sa.DateTime(timezone=True)),
        sa.Column("credits_seen_at", sa.DateTime(timezone=True)),
        *_stamps(),
    )
    op.create_table(
        "vehicle_profiles",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "asset_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("assets.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("make", sa.String(60), nullable=False),
        sa.Column("model", sa.String(100), nullable=False),
        sa.Column("year", sa.Integer(), nullable=False),
        sa.Column("odometer_miles", sa.Integer()),
        sa.Column("odometer_on", sa.Date()),
        sa.Column("vin", sa.String(17)),
        sa.Column("fuel", sa.String(20)),
        sa.Column("decoded", postgresql.JSONB()),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("next_check_on", sa.Date()),
        sa.Column("last_checked_at", sa.DateTime(timezone=True)),
        sa.Column("last_error", sa.Text()),
        sa.Column("last_error_at", sa.DateTime(timezone=True)),
        *_stamps(),
    )


def downgrade() -> None:
    op.drop_table("vehicle_profiles")
    op.drop_table("vehicle_valuation_settings")
