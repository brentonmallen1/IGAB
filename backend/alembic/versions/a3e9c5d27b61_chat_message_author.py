"""Chat: who sent each message.

A conversation recorded who started it, and nothing recorded who wrote each
message in it. The chat log is shared by the household, so a second person
continuing a chat was indistinguishable from the first — to the panel and to
the model, which needs to know whose "I" it is reading.

Nullable, and not a foreign key: `ai_messages` reaches its budget through its
conversation, and such a table may point only at tables inside the budget
graph (`db/budget_scope.py`), which `users` is not. Accounts are deactivated
rather than deleted, so an id here does not dangle in practice.

Existing questions take the conversation's starter, which is who wrote them —
until now nothing let a second person be told apart, so there is no better
answer on record.

Revision ID: a3e9c5d27b61
Revises: f2d8b6c13a47
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "a3e9c5d27b61"
down_revision = "f2d8b6c13a47"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ai_messages",
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.execute(
        """
        UPDATE ai_messages AS m
        SET user_id = c.user_id
        FROM ai_conversations AS c
        WHERE m.conversation_id = c.id AND m.role = 'user'
        """
    )


def downgrade() -> None:
    op.drop_column("ai_messages", "user_id")
