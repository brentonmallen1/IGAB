"""Chat: a running summary of older messages, and how full the chat is.

History was the last twenty messages regardless of size. It is now sized to
the model's context, and what no longer fits is folded into `summary`;
`summary_through_seq` is the last message it covers (`ai_messages.seq`, the
only total order those rows have). The messages themselves are never deleted.

`context_tokens` and `context_window` are the model's own token count for the
last round trip and the window it ran in — what the panel's "how full is this
chat" meter divides. Stored so a reopened chat shows it without a model call.

All nullable: an existing conversation has no summary and has not been
measured.

Revision ID: f2d8b6c13a47
Revises: e1c4a7b90d25
"""

import sqlalchemy as sa
from alembic import op

revision = "f2d8b6c13a47"
down_revision = "e1c4a7b90d25"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ai_conversations", sa.Column("summary", sa.Text(), nullable=True))
    op.add_column(
        "ai_conversations", sa.Column("summary_through_seq", sa.BigInteger(), nullable=True)
    )
    op.add_column("ai_conversations", sa.Column("context_tokens", sa.Integer(), nullable=True))
    op.add_column("ai_conversations", sa.Column("context_window", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("ai_conversations", "context_window")
    op.drop_column("ai_conversations", "context_tokens")
    op.drop_column("ai_conversations", "summary_through_seq")
    op.drop_column("ai_conversations", "summary")
