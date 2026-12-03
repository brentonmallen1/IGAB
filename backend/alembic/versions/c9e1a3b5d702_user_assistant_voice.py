"""Users: how the assistant sounds to them, per person.

A personality for every answer (steady, warm, playful, dry, cheer, plain),
chosen by each person, beside the coach's directness. Nullable; null is the
household's voice (`ai.voice.SETTING_DEFAULT`).

Revision ID: c9e1a3b5d702
Revises: b8d0f2a4c693
"""

import sqlalchemy as sa
from alembic import op

revision = "c9e1a3b5d702"
down_revision = "b8d0f2a4c693"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("assistant_voice", sa.String(16), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "assistant_voice")
