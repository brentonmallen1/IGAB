"""Houses' estimated values read from RealtyAPI.

- `property_valuation_settings`: a budget's key (encrypted), cadence, chosen
  sites, how the estimators are blended (median or mean), and the account's
  last-seen credit balance. One row per budget.
- `property_profiles`: a house's address, its tracking switch, the sites'
  cached ids, each site's latest outcome and page details, and when it is
  next due. One row per asset.
- `asset_valuations`: every estimator's dated figure, value or rent — the
  per-source series. Apart from `asset_value_snapshots`, which stays the
  one-point-a-day register net worth reads.

Nothing existing changes, so nothing is backfilled.

Revision ID: c4e9a2f6b8d1
Revises: b5d1e8f2a7c3
Create Date: 2026-12-09
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c4e9a2f6b8d1"
down_revision: str | Sequence[str] | None = "b5d1e8f2a7c3"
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
        "property_valuation_settings",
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
        sa.Column(
            "providers",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("blend", sa.String(10), nullable=False, server_default="median"),
        sa.Column("credits_limit", sa.Integer()),
        sa.Column("credits_remaining", sa.Integer()),
        sa.Column("credits_seen_at", sa.DateTime(timezone=True)),
        *_stamps(),
    )
    op.create_table(
        "property_profiles",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "asset_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("assets.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("address", sa.String(300), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("zpid", sa.String(40)),
        sa.Column("redfin_property_id", sa.String(40)),
        sa.Column("redfin_listing_id", sa.String(40)),
        sa.Column("next_check_on", sa.Date()),
        sa.Column("last_checked_at", sa.DateTime(timezone=True)),
        sa.Column("last_error", sa.Text()),
        sa.Column("last_error_at", sa.DateTime(timezone=True)),
        sa.Column(
            "provider_status",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column("backfilled_at", sa.DateTime(timezone=True)),
        sa.Column("details", postgresql.JSONB()),
        *_stamps(),
    )
    op.create_table(
        "asset_valuations",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "asset_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("assets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(10), nullable=False, server_default="value"),
        sa.Column("estimator", sa.String(30), nullable=False),
        sa.Column("date", sa.Date(), nullable=False),
        sa.Column("value", sa.Numeric(19, 4), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.UniqueConstraint("asset_id", "kind", "estimator", "date", name="uq_asset_valuation_day"),
    )
    op.create_index("ix_asset_valuations_asset_id", "asset_valuations", ["asset_id"])


def downgrade() -> None:
    op.drop_index("ix_asset_valuations_asset_id", table_name="asset_valuations")
    op.drop_table("asset_valuations")
    op.drop_table("property_profiles")
    op.drop_table("property_valuation_settings")
