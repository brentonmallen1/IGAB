"""Chat: a model per conversation, and how long an answer was thought about.

`ai_conversations.model` lets one chat use a different model from the
assistant's default without changing that default for everything else. Null
means "follow the default", which is every existing conversation.

`ai_messages.thinking_ms` is the reasoning time the panel shows beside a
stored answer ("Thought for 6 seconds"). It was only ever known while the
answer was arriving, so a reopened conversation could not say. Null for
messages written before this, which read "Thinking" with no figure.

Revision ID: e1c4a7b90d25
Revises: d7a3f9e2c614
"""

import sqlalchemy as sa
from alembic import op

revision = "e1c4a7b90d25"
down_revision = "d7a3f9e2c614"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("ai_conversations", sa.Column("model", sa.String(200), nullable=True))
    op.add_column("ai_messages", sa.Column("thinking_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("ai_messages", "thinking_ms")
    op.drop_column("ai_conversations", "model")
