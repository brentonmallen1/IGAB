"""Repair: the url column on ai_memories, where it is missing.

`d4f6b8a1c359_ai_memories` gained its `url` column in a review fix after a
development database had already run the first version from its branch, which
kept a table without it. Every conversation that kept a memory then failed to
load. Added here only where it is missing, so a database created from the
corrected migration is untouched.

Revision ID: b8d0f2a4c693
Revises: a7c9e1f3b682
"""

from alembic import op

revision = "b8d0f2a4c693"
down_revision = "a7c9e1f3b682"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE ai_memories ADD COLUMN IF NOT EXISTS url TEXT")


def downgrade() -> None:
    # The column belongs to d4f6b8a1c359; this revision only made sure of it.
    pass
