"""Migration c7e2a9d4f1b6: a scan's one photo becomes its first view.

Upgraded through the real chain to the revision before, jobs inserted as the
old schema had them, then upgraded to head — and down and up again, which
must run on what the first upgrade made.
"""

import json
import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import create_engine, insert, text

from .emergency_fund_adoption_cases import _account, _t, insert_budget
from .test_migrations_match_models import _run_migrations, _url, scratch_dbs  # noqa: F401

BEFORE = "e5b8c3d1f7a2"
STAGED = "ai_staging/1f2e/receipt.jpg"


def _job(conn, budget_id, payload, *, attachment_id=None) -> uuid.UUID:
    """A job as the old schema stored it: `payload` is raw JSON text, so a
    scalar or a JSON null can be written as a past bug might have left it."""
    job_id = conn.execute(
        insert(_t("ai_jobs"))
        .values(budget_id=budget_id, kind="receipt", status="done")
        .returning(_t("ai_jobs").c.id)
    ).scalar_one()
    conn.execute(
        text("UPDATE ai_jobs SET payload = CAST(:p AS jsonb), attachment_id = :a WHERE id = :i"),
        {"p": payload, "a": attachment_id, "i": job_id},
    )
    return job_id


def _payload(conn, job_id):
    return conn.execute(
        text("SELECT payload::text FROM ai_jobs WHERE id = :i"), {"i": job_id}
    ).scalar_one()


def test_every_scan_keeps_its_photo_and_its_staged_file(scratch_dbs):  # noqa: F811
    database, _ = scratch_dbs
    _run_migrations(database, BEFORE)
    engine = create_engine(_url(database))
    try:
        with engine.begin() as conn:
            budget_id = insert_budget(conn, "Household")
            account_id = _account(
                conn, budget_id, "Checking", key="checking", on_budget=True, counts_as_savings=False
            )
            attachments = []
            for amount in ("-42.50", "-18.00"):
                txn_id = conn.execute(
                    insert(_t("transactions"))
                    .values(
                        budget_id=budget_id,
                        account_id=account_id,
                        date=date(2026, 8, 1),
                        amount=Decimal(amount),
                    )
                    .returning(_t("transactions").c.id)
                ).scalar_one()
                attachments.append(
                    conn.execute(
                        insert(_t("transaction_attachments"))
                        .values(
                            transaction_id=txn_id,
                            filename=f"{uuid.uuid4().hex}.webp",
                            original_filename="receipt.jpg",
                            content_type="image/webp",
                            file_size=123,
                        )
                        .returning(_t("transaction_attachments").c.id)
                    ).scalar_one()
                )
            placed = [
                _job(conn, budget_id, json.dumps({"account_id": str(account_id)}), attachment_id=a)
                for a in attachments
            ]
            queued = _job(conn, budget_id, json.dumps({"staged_path": STAGED}))
            described = _job(conn, budget_id, json.dumps({"text": "coffee 4.50"}))
            # The guards: a JSON null where the path would be, and payloads
            # that are not objects at all. Unguarded, `payload - 'staged_path'`
            # on a scalar raises and takes the deploy down with it.
            null_path = _job(conn, budget_id, json.dumps({"staged_path": None}))
            null_payload = _job(conn, budget_id, "null")
            scalar_payload = _job(conn, budget_id, '"receipt.jpg"')

        _run_migrations(database)

        with engine.connect() as conn:
            views = conn.execute(
                text("SELECT job_id, attachment_id, position FROM ai_job_views ORDER BY position")
            ).all()
            assert sorted(views) == sorted(
                [(placed[0], attachments[0], 0), (placed[1], attachments[1], 0)]
            )
            assert not conn.execute(
                text(
                    "SELECT 1 FROM information_schema.columns"
                    " WHERE table_name = 'ai_jobs' AND column_name = 'attachment_id'"
                )
            ).first()
            assert json.loads(_payload(conn, queued)) == {"staged_paths": [STAGED]}
            assert json.loads(_payload(conn, described)) == {"text": "coffee 4.50"}
            assert json.loads(_payload(conn, null_path)) == {"staged_path": None}
            assert _payload(conn, null_payload) == "null"
            assert _payload(conn, scalar_payload) == '"receipt.jpg"'

        _run_migrations(database, BEFORE, command="downgrade")

        with engine.connect() as conn:
            back = dict(
                conn.execute(
                    text("SELECT id, attachment_id FROM ai_jobs WHERE attachment_id IS NOT NULL")
                ).all()
            )
            assert back == dict(zip(placed, attachments, strict=True))
            assert json.loads(_payload(conn, queued)) == {"staged_path": STAGED}

        # Up again, on what the downgrade left.
        _run_migrations(database)
        with engine.connect() as conn:
            count = conn.execute(text("SELECT count(*) FROM ai_job_views")).scalar_one()
            assert count == 2
    finally:
        engine.dispose()
