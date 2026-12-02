"""Chat: changes the assistant proposes, and what became of each.

The assistant could only read. It can now propose a move of money, a new
assigned amount, or covering an overspent envelope; each proposal is a row
here, and the budget is written only when one goes from `pending` to
`applied` — by a person pressing Confirm, or at once where a setting allows.

`batch_id`, `asked_by` and `decided_by` are plain UUIDs on purpose: the first
is a change-log correlation value, and the other two are accounts, outside
the budget graph this table reaches through its conversation
(`db/budget_scope.py`).

Revision ID: b7d2f0a94c16
Revises: a3e9c5d27b61
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "b7d2f0a94c16"
down_revision = "a3e9c5d27b61"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ai_actions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "conversation_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("ai_conversations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "message_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("ai_messages.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("params", postgresql.JSONB(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("error", sa.Text(), nullable=True),
        sa.Column("auto", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("batch_id", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("asked_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("decided_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index(
        "ix_ai_actions_conversation", "ai_actions", ["conversation_id", "created_at"]
    )


def downgrade() -> None:
    op.drop_index("ix_ai_actions_conversation", table_name="ai_actions")
    op.drop_table("ai_actions")
