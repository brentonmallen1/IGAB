"""Page snapshots: what a product page said when someone read it.

Each time a pasted link or a wish's link is read, its stated price and,
when the household keeps them, a screenshot are recorded — a price history
of the household's own, as often as someone looked. Keyed by the link, so a
wish finds the readings of its url whenever they were made.

Revision ID: a7c9e1f3b682
Revises: f6b8d0e2a571
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "a7c9e1f3b682"
down_revision = "f6b8d0e2a571"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "page_snapshots",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "budget_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("budgets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("url", sa.Text(), nullable=False),
        sa.Column("link_key", sa.Text(), nullable=False),
        sa.Column("final_url", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("price", sa.Numeric(19, 4), nullable=True),
        sa.Column("currency", sa.String(8), nullable=True),
        sa.Column("via", sa.String(16), nullable=False),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("screenshot_path", sa.Text(), nullable=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "seen_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index(
        "ix_page_snapshots_budget_link_seen",
        "page_snapshots",
        ["budget_id", "link_key", "seen_at"],
    )


def downgrade() -> None:
    op.drop_index("ix_page_snapshots_budget_link_seen", table_name="page_snapshots")
    op.drop_table("page_snapshots")
