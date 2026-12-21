"""A receipt scan keeps every photo of the receipt, not one.

- `ai_job_views`: one row per photo stored on the scan's transaction, in
  order. Backfilled with one row per job from `ai_jobs.attachment_id`, which
  is then dropped — one list, no "first photo plus extras".
- `ai_jobs.payload.staged_path` (one staged photo) becomes
  `staged_paths` (a list), for jobs still waiting to be read or placed.

Revision ID: c7e2a9d4f1b6
Revises: e5b8c3d1f7a2
Create Date: 2026-12-21
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c7e2a9d4f1b6"
down_revision: str | Sequence[str] | None = "e5b8c3d1f7a2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_job_views",
        sa.Column(
            "job_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("ai_jobs.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "attachment_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("transaction_attachments.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("position", sa.Integer(), nullable=False),
    )
    op.create_index("ix_ai_job_views_attachment_id", "ai_job_views", ["attachment_id"])
    op.execute(
        "INSERT INTO ai_job_views (job_id, attachment_id, position)"
        " SELECT id, attachment_id, 0 FROM ai_jobs WHERE attachment_id IS NOT NULL"
    )
    op.drop_column("ai_jobs", "attachment_id")
    # jsonb_typeof guards a payload that is not an object (a JSON null or a
    # scalar): `-` on one of those raises, and one bad row would stop the
    # deploy (see the v2026.12.3 change_log incident).
    op.execute(
        "UPDATE ai_jobs SET payload = (payload - 'staged_path')"
        " || jsonb_build_object('staged_paths', jsonb_build_array(payload -> 'staged_path'))"
        " WHERE jsonb_typeof(payload) = 'object'"
        " AND jsonb_typeof(payload -> 'staged_path') = 'string'"
    )


def downgrade() -> None:
    op.add_column(
        "ai_jobs",
        sa.Column(
            "attachment_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("transaction_attachments.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_ai_jobs_attachment_id", "ai_jobs", ["attachment_id"])
    # The old schema holds one photo: the first view.
    op.execute(
        "UPDATE ai_jobs SET attachment_id = v.attachment_id FROM ai_job_views v"
        " WHERE v.job_id = ai_jobs.id AND v.position = ("
        "   SELECT min(position) FROM ai_job_views WHERE job_id = ai_jobs.id)"
    )
    op.execute(
        "UPDATE ai_jobs SET payload = (payload - 'staged_paths')"
        " || jsonb_build_object('staged_path', payload -> 'staged_paths' -> 0)"
        " WHERE jsonb_typeof(payload) = 'object'"
        " AND jsonb_typeof(payload -> 'staged_paths') = 'array'"
        " AND jsonb_array_length(payload -> 'staged_paths') > 0"
    )
    op.drop_index("ix_ai_job_views_attachment_id", table_name="ai_job_views")
    op.drop_table("ai_job_views")
