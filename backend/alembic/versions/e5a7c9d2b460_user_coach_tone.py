"""Users: how direct the assistant is about a purchase, per person.

When someone is weighing a purchase the assistant gives the figures and asks
questions rather than a verdict, and how it does that is a matter of taste:
gentle, balanced or blunt. Kept on the user, because two people sharing a
budget can want to be spoken to differently about it.

Nullable; null is the default tone (`ai.coach.DEFAULT_TONE`).

Revision ID: e5a7c9d2b460
Revises: d4f6b8a1c359
"""

import sqlalchemy as sa
from alembic import op

revision = "e5a7c9d2b460"
down_revision = "d4f6b8a1c359"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("coach_tone", sa.String(16), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "coach_tone")
