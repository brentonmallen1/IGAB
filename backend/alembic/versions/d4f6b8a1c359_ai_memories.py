"""Chat: what the assistant keeps between conversations.

Two kinds of memory, both things a person told it: something they considered
buying and what they decided, and a fact about their plans. Budget-wide like
the chat log, each entry marked with who it came from, and deleted outright
when someone asks it to forget.

`user_id` is a plain UUID: an account, outside the budget graph
(`db/budget_scope.py`).

Revision ID: d4f6b8a1c359
Revises: c8e1a3f5b927
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "d4f6b8a1c359"
down_revision = "c8e1a3f5b927"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_memories",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "budget_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("budgets.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(8), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("amount", sa.Numeric(19, 4), nullable=True),
        sa.Column("decision", sa.String(16), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("url", sa.Text(), nullable=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "message_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("ai_messages.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.create_index("ix_ai_memories_budget_updated", "ai_memories", ["budget_id", "updated_at"])


def downgrade() -> None:
    op.drop_index("ix_ai_memories_budget_updated", table_name="ai_memories")
    op.drop_table("ai_memories")
