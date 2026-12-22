"""AI jobs API: submit/list/detail/retry/delete, ownership scoping, AI
provenance on a person's create, and the has_attachment filter."""

import hashlib
import uuid
from datetime import date
from decimal import Decimal
from io import BytesIO

import pytest
from PIL import Image
from sqlalchemy import func, select

import igab.config
from igab.db.models import AIJob, ChangeLog
from igab.services.ai_service import AIService
from igab.services.settings_service import SettingsService

from .factories import (
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_transaction,
    create_user,
)


def tiny_jpeg(color: str = "white") -> bytes:
    buf = BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, "JPEG")
    return buf.getvalue()


def photos(*colors: str) -> list[tuple[str, tuple[str, bytes, str]]]:
    """Several photos for one multipart field — every phone names its
    pictures image.jpg."""
    return [("files", ("image.jpg", tiny_jpeg(c), "image/jpeg")) for c in colors]


@pytest.fixture
def attachments_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(igab.config.settings, "ATTACHMENTS_DIR", str(tmp_path))
    return tmp_path


async def _setup(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    account = await create_account(db_session, budget, "Checking")
    return budget, account


async def _submit(api_client, budget, account, **extra):
    return await api_client.post(
        f"/api/v1/{budget.id}/ai/receipts",
        files={"files": ("receipt.jpg", tiny_jpeg(), "image/jpeg")},
        data={"account_id": str(account.id), "client_today": "2026-08-02", **extra},
    )


class TestSubmitReceipt:
    async def test_submit_queues_job_and_stages_file(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        resp = await _submit(api_client, budget, account)
        assert resp.status_code == 202, resp.text
        body = resp.json()
        assert body["status"] == "queued"
        assert body["kind"] == "receipt"
        # staged_paths are internal — never exposed
        assert "staged_paths" not in body["payload"]

        job = await db_session.get(AIJob, uuid.UUID(body["id"]))
        assert job is not None
        [staged] = [attachments_dir / p for p in job.payload["staged_paths"]]
        assert staged.exists()
        assert staged.read_bytes() == tiny_jpeg()

    async def test_foreign_budget_404(self, api_client, db_session, attachments_dir):
        other = await create_user(db_session, email="other@example.com")
        foreign_budget = await create_budget(db_session, other)
        foreign_account = await create_account(db_session, foreign_budget, "Their Checking")
        resp = await _submit(api_client, foreign_budget, foreign_account)
        assert resp.status_code == 404

    async def test_foreign_account_404(self, api_client, db_session, attachments_dir):
        budget, _ = await _setup(api_client, db_session)
        other = await create_user(db_session, email="other2@example.com")
        foreign_budget = await create_budget(db_session, other)
        foreign_account = await create_account(db_session, foreign_budget, "Their Checking")
        resp = await _submit(api_client, budget, foreign_account)
        assert resp.status_code == 404

    async def test_bad_content_type_rejected(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files={"files": ("notes.txt", b"lunch was $12", "text/plain")},
            data={"account_id": str(account.id)},
        )
        assert resp.status_code == 400

    async def test_bad_client_today_rejected(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        resp = await _submit(api_client, budget, account, client_today="last tuesday")
        assert resp.status_code == 422

    async def test_queues_even_when_the_model_cannot_do_vision(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """A model that can't read images must never cost the user their photo.

        This endpoint used to probe for vision support and reject with a 422
        *before* staging the file or inserting the job — so the upload was
        destroyed, with nothing to retry and no record it happened. Capability
        problems belong to the worker, which still produces a $0 needs-review
        transaction with the image attached. Regression guard: if a pre-flight
        capability gate is ever reintroduced here, this fails.
        """

        async def no_vision(self):
            return False, "text-only-model", False

        monkeypatch.setattr(AIService, "check_vision_support", no_vision)

        budget, account = await _setup(api_client, db_session)
        resp = await _submit(api_client, budget, account)

        assert resp.status_code == 202, resp.text
        job = await db_session.get(AIJob, uuid.UUID(resp.json()["id"]))
        assert job is not None
        assert job.status == "queued"
        # The photo is on disk, so the worker can still attach it to a stub.
        [staged] = [attachments_dir / p for p in job.payload["staged_paths"]]
        assert staged.exists()
        assert staged.read_bytes() == tiny_jpeg()

    async def test_no_ollama_host_still_rejected(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """The one genuine 'nothing will ever process this' state stays a 503."""

        async def blank_host(self, key, default=None):
            return "" if key == "ollama_host" else default

        monkeypatch.setattr(SettingsService, "get", blank_host)
        budget, account = await _setup(api_client, db_session)
        resp = await _submit(api_client, budget, account)
        assert resp.status_code == 503


class TestDuplicateReceipts:
    """Submitting the same receipt twice would double-count the expense — a
    correctness problem on a budgeting app, not just clutter."""

    async def _attach(self, db_session, budget, account, content: bytes):
        from igab.repositories.attachment_repo import AttachmentRepository
        from igab.services.attachment_service import AttachmentService

        txn = await create_transaction(db_session, budget, account, "-42.50", date(2026, 8, 2))
        svc = AttachmentService(AttachmentRepository(db_session))
        await svc.upload(txn, content, "receipt.jpg", "image/jpeg")
        return txn

    async def test_rejects_a_receipt_already_in_the_budget(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await self._attach(db_session, budget, account, tiny_jpeg())

        resp = await _submit(api_client, budget, account)
        assert resp.status_code == 409, resp.text
        detail = resp.json()["detail"]
        # The client needs the transaction so it can offer to open it — a bare
        # refusal would leave the user with no idea where the original went.
        assert detail["transaction_id"] == str(txn.id)

        jobs = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert jobs["total_count"] == 0, "a duplicate must not queue work"

    async def test_hashes_the_uploaded_bytes_not_the_stored_copy(
        self, api_client, db_session, attachments_dir
    ):
        """The stored file is a re-encoded WebP. Hashing that would never match
        a resubmission of the original JPEG, silently disabling the check."""
        budget, account = await _setup(api_client, db_session)
        await self._attach(db_session, budget, account, tiny_jpeg())

        from igab.db.models import TransactionAttachment

        row = (await db_session.execute(select(TransactionAttachment))).scalars().first()
        assert row.content_hash == hashlib.sha256(tiny_jpeg()).hexdigest()

    async def test_a_different_receipt_still_goes_through(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        other = BytesIO()
        Image.new("RGB", (64, 64), "black").save(other, "JPEG")
        await self._attach(db_session, budget, account, other.getvalue())

        assert (await _submit(api_client, budget, account)).status_code == 202

    async def test_scoped_to_the_budget(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        other_budget = await create_budget(db_session, api_client.test_user)
        other_account = await create_account(db_session, other_budget, "Other")
        await self._attach(db_session, other_budget, other_account, tiny_jpeg())

        # Same image, different budget — a legitimately separate record.
        assert (await _submit(api_client, budget, account)).status_code == 202

    async def test_deleted_transactions_free_the_receipt(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await self._attach(db_session, budget, account, tiny_jpeg())
        txn.is_deleted = True
        await db_session.flush()

        # The user threw it away; re-submitting must not be blocked forever.
        assert (await _submit(api_client, budget, account)).status_code == 202


class TestAINeedsReviewCount:
    """The header badge's count. It must survive the job finishing — the old
    active-only count dropped to zero at exactly the moment the user had
    something to look at."""

    async def _count(self, api_client, budget):
        resp = await api_client.get(f"/api/v1/{budget.id}/ai/jobs/active-count")
        assert resp.status_code == 200, resp.text
        return resp.json()

    async def test_counts_unapproved_ai_transactions(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        await create_transaction(
            db_session,
            budget,
            account,
            "-12.50",
            date(2026, 8, 2),
            approved=False,
            created_via="ai_receipt",
            cleared="uncleared",
        )
        await create_transaction(
            db_session,
            budget,
            account,
            "-4.00",
            date(2026, 8, 2),
            approved=False,
            created_via="ai_nl",
            cleared="uncleared",
        )
        body = await self._count(api_client, budget)
        assert body["needs_review"] == 2
        # No jobs were queued — the two counts are independent on purpose.
        assert body["count"] == 0

    async def test_excludes_approved_and_non_ai_rows(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        # Approved AI row — already dealt with.
        await create_transaction(
            db_session,
            budget,
            account,
            "-1.00",
            date(2026, 8, 2),
            approved=True,
            created_via="ai_receipt",
            cleared="uncleared",
        )
        # Unapproved, but from a bank import rather than the AI.
        await create_transaction(
            db_session,
            budget,
            account,
            "-2.00",
            date(2026, 8, 2),
            approved=False,
            created_via=None,
            cleared="uncleared",
        )
        assert (await self._count(api_client, budget))["needs_review"] == 0

    async def test_excludes_pending_deleted_and_split_children(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        common = dict(approved=False, created_via="ai_receipt")
        # Pending rows aren't actionable yet.
        await create_transaction(
            db_session,
            budget,
            account,
            "-1.00",
            date(2026, 8, 2),
            cleared="pending",
            **common,
        )
        await create_transaction(
            db_session,
            budget,
            account,
            "-2.00",
            date(2026, 8, 2),
            cleared="uncleared",
            is_deleted=True,
            **common,
        )
        parent = await create_transaction(
            db_session,
            budget,
            account,
            "-9.00",
            date(2026, 8, 2),
            cleared="uncleared",
            is_split=True,
            approved=True,
            created_via="ai_receipt",
        )
        # A split child would otherwise double-count against its parent.
        await create_transaction(
            db_session,
            budget,
            account,
            "-9.00",
            date(2026, 8, 2),
            cleared="uncleared",
            parent_transaction_id=parent.id,
            **common,
        )
        assert (await self._count(api_client, budget))["needs_review"] == 0

    async def test_scoped_to_the_budget(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        other_budget = await create_budget(db_session, api_client.test_user)
        other_account = await create_account(db_session, other_budget, "Other")
        await create_transaction(
            db_session,
            other_budget,
            other_account,
            "-5.00",
            date(2026, 8, 2),
            approved=False,
            created_via="ai_receipt",
            cleared="uncleared",
        )
        assert (await self._count(api_client, budget))["needs_review"] == 0
        assert (await self._count(api_client, other_budget))["needs_review"] == 1


class TestServedNeedsReview:
    """`needs_review` on a job row.

    The page lists jobs; approval is a fact about the transaction a job
    created. The client has a transaction id and nothing else about that row,
    so the server answers — with `AI_NEEDS_REVIEW`, the same expression the
    badge's count sums. That is the point: the number on the nav item and the
    rows filed under "Needs your approval" are one population.
    """

    async def _job_for(self, db_session, budget, txn_id, status="done"):
        job = AIJob(
            budget_id=budget.id,
            kind="receipt",
            status=status,
            payload={},
            transaction_id=txn_id,
        )
        db_session.add(job)
        await db_session.commit()
        return job

    async def _ai_txn(self, db_session, budget, account, **over):
        return await create_transaction(
            db_session,
            budget,
            account,
            "-12.50",
            date(2026, 8, 2),
            **{
                "approved": False,
                "created_via": "ai_receipt",
                "cleared": "uncleared",
                **over,
            },
        )

    async def _list(self, api_client, budget, **params):
        resp = await api_client.get(f"/api/v1/{budget.id}/ai/jobs", params=params)
        assert resp.status_code == 200, resp.text
        return resp.json()

    async def test_true_while_the_transaction_waits(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account)
        await self._job_for(db_session, budget, txn.id)

        body = await self._list(api_client, budget)
        assert [j["needs_review"] for j in body["jobs"]] == [True]

    async def test_flips_when_the_transaction_is_approved(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account)
        await self._job_for(db_session, budget, txn.id)

        resp = await api_client.post(f"/api/v1/transactions/{txn.id}/approve")
        assert resp.status_code == 200, resp.text

        body = await self._list(api_client, budget)
        assert [j["needs_review"] for j in body["jobs"]] == [False]
        # And the badge agrees, because it reads the same expression.
        count = await api_client.get(f"/api/v1/{budget.id}/ai/jobs/active-count")
        assert count.json()["needs_review"] == 0

    async def test_false_for_a_job_with_no_transaction(
        self, api_client, db_session, attachments_dir
    ):
        # A queued job has created nothing yet. It must still appear in the
        # log — an EXISTS rather than a join, so nothing drops out of the list.
        budget, _ = await _setup(api_client, db_session)
        await self._job_for(db_session, budget, None, status="queued")

        body = await self._list(api_client, budget)
        assert len(body["jobs"]) == 1
        assert body["jobs"][0]["needs_review"] is False

    async def test_false_once_the_transaction_is_deleted(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account)
        await self._job_for(db_session, budget, txn.id)

        resp = await api_client.delete(
            f"/api/v1/transactions/{txn.id}", params={"budget_id": str(budget.id)}
        )
        assert resp.status_code in (200, 204), resp.text

        body = await self._list(api_client, budget)
        assert body["jobs"][0]["needs_review"] is False

    async def test_pending_rows_are_not_waiting_work(self, api_client, db_session, attachments_dir):
        # Mirrors the badge's population: a pending amount is provisional, so
        # it is not something the user can act on yet.
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account, cleared="pending")
        await self._job_for(db_session, budget, txn.id)

        body = await self._list(api_client, budget)
        assert body["jobs"][0]["needs_review"] is False

    async def test_the_filter_splits_the_log_in_two(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        waiting = await self._ai_txn(db_session, budget, account)
        done = await self._ai_txn(db_session, budget, account, approved=True)
        await self._job_for(db_session, budget, waiting.id)
        await self._job_for(db_session, budget, done.id)

        pending = await self._list(api_client, budget, needs_review="true")
        history = await self._list(api_client, budget, needs_review="false")

        assert [j["transaction_id"] for j in pending["jobs"]] == [str(waiting.id)]
        assert [j["transaction_id"] for j in history["jobs"]] == [str(done.id)]
        # Two sections, every job in exactly one of them.
        assert pending["total_count"] + history["total_count"] == 2

    async def test_every_serving_path_carries_the_field(
        self, api_client, db_session, attachments_dir
    ):
        """The schema requires it, so a path that forgets to load it raises.

        Detail, retry and reprocess all serialise a job they have just read or
        written; this is the checklist that says each of them still asks for
        the computed field.
        """
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account)
        job = await self._job_for(db_session, budget, txn.id, status="error")

        detail = await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job.id}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["needs_review"] is True

        retry = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job.id}/retry")
        assert retry.status_code == 200, retry.text
        assert retry.json()["needs_review"] is True

    async def test_reprocess_still_carries_it(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        txn = await self._ai_txn(db_session, budget, account)
        job = await self._job_for(db_session, budget, txn.id, status="done")

        resp = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job.id}/reprocess")
        assert resp.status_code == 200, resp.text
        assert resp.json()["needs_review"] is True


class TestServedTransactionAccount:
    """`transaction_account_id` on a job row.

    The review list has to name the account, because the account is the one
    field on an AI draft that no model chose — it is whatever was selected
    before the photo. A receipt filed against the wrong card was approved
    looking correct and only surfaced later, as a balance that did not match.

    Served rather than read from `payload["account_id"]`: the payload records
    where the scan was SUBMITTED, and naming the account a row has since left
    is the same failure with a different spelling.
    """

    async def test_names_the_account_the_transaction_is_in(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await create_transaction(
            db_session, budget, account, "-12.50", date(2026, 8, 2), approved=False
        )
        job = AIJob(
            budget_id=budget.id,
            kind="receipt",
            status="done",
            payload={},
            transaction_id=txn.id,
        )
        db_session.add(job)
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert body["jobs"][0]["transaction_account_id"] == str(account.id)

    async def test_follows_the_row_when_it_moves(self, api_client, db_session, attachments_dir):
        # The payload still says Checking. The row is on the card, and the
        # review list must say so.
        budget, account = await _setup(api_client, db_session)
        card = await create_account(db_session, budget, "Sapphire Visa")
        txn = await create_transaction(
            db_session, budget, account, "-12.50", date(2026, 8, 2), approved=False
        )
        job = AIJob(
            budget_id=budget.id,
            kind="receipt",
            status="done",
            payload={"account_id": str(account.id)},
            transaction_id=txn.id,
        )
        db_session.add(job)
        await db_session.commit()

        moved = await api_client.patch(
            f"/api/v1/transactions/{txn.id}",
            params={"budget_id": str(budget.id)},
            json={"account_id": str(card.id)},
        )
        assert moved.status_code == 200, moved.text

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert body["jobs"][0]["transaction_account_id"] == str(card.id)

    async def test_is_null_with_no_transaction(self, api_client, db_session, attachments_dir):
        # A queued job has created nothing yet; the log outlives what it
        # creates, so the row still appears.
        budget, _ = await _setup(api_client, db_session)
        db_session.add(AIJob(budget_id=budget.id, kind="receipt", status="queued", payload={}))
        await db_session.commit()

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert body["jobs"][0]["transaction_account_id"] is None


class TestServedTransactionCategory:
    """`transaction_category_id` and `transaction_is_split` on a job row.

    The review list named the model's reason, and nothing about where the row
    was actually filed: an uncategorized row and one filed where the model
    said looked the same until someone opened the register. The model's pick
    is a label in `result.draft`, and it stays the model's record. So the
    category the row is in NOW is served beside it, the way the account is.

    The served-field checklist: every listing path carries both fields, they
    follow a change made after the scan, and every endpoint that mutates a
    job serializes them.
    """

    async def _filed(self, db_session, budget, account, category, **over):
        return await create_transaction(
            db_session,
            budget,
            account,
            "-12.50",
            date(2026, 8, 2),
            **{
                "approved": False,
                "created_via": "ai_receipt",
                "cleared": "uncleared",
                "category": category,
                **over,
            },
        )

    async def _job_for(self, db_session, budget, txn_id, status="done", draft_category=None):
        job = AIJob(
            budget_id=budget.id,
            kind="receipt",
            status=status,
            payload={},
            result={"draft": {"category": draft_category}} if draft_category else None,
            transaction_id=txn_id,
        )
        db_session.add(job)
        await db_session.commit()
        return job

    async def _groceries(self, db_session, budget):
        group = await create_category_group(db_session, budget, "Everyday")
        groceries = await create_category(db_session, budget, group, "Groceries")
        dining = await create_category(db_session, budget, group, "Dining Out")
        return groceries, dining

    @staticmethod
    def _fields(job: dict) -> tuple:
        return job["transaction_category_id"], job["transaction_is_split"]

    async def test_every_listing_path_carries_it(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        groceries, _ = await self._groceries(db_session, budget)
        txn = await self._filed(db_session, budget, account, groceries)
        job = await self._job_for(db_session, budget, txn.id)
        expected = (str(groceries.id), False)

        everything = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        waiting = (
            await api_client.get(f"/api/v1/{budget.id}/ai/jobs", params={"needs_review": "true"})
        ).json()
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job.id}")).json()

        assert [self._fields(j) for j in everything["jobs"]] == [expected]
        assert [self._fields(j) for j in waiting["jobs"]] == [expected]
        assert self._fields(detail) == expected

        # And History, the negated filter, once the row is approved.
        txn.approved = True
        await db_session.commit()
        history = (
            await api_client.get(f"/api/v1/{budget.id}/ai/jobs", params={"needs_review": "false"})
        ).json()
        assert [self._fields(j) for j in history["jobs"]] == [expected]

    async def test_the_rows_date_is_served_and_follows_a_redate(
        self, api_client, db_session, attachments_dir
    ):
        """`transaction_date` picks the month whose envelope balances the
        row's category picker shows. It is the row's date now, not the
        draft's, and None with no row."""
        budget, account = await _setup(api_client, db_session)
        groceries, _ = await self._groceries(db_session, budget)
        txn = await self._filed(db_session, budget, account, groceries)
        job = await self._job_for(db_session, budget, txn.id)
        orphan = await self._job_for(db_session, budget, None, status="queued")

        def dates(body):
            return {j["id"]: j["transaction_date"] for j in body["jobs"]}

        listed = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert dates(listed) == {str(job.id): "2026-08-02", str(orphan.id): None}
        waiting = (
            await api_client.get(f"/api/v1/{budget.id}/ai/jobs", params={"needs_review": "true"})
        ).json()
        assert dates(waiting)[str(job.id)] == "2026-08-02"

        txn.date = date(2026, 7, 30)
        await db_session.commit()
        detail = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job.id}")).json()
        assert detail["transaction_date"] == "2026-07-30"

    async def test_a_split_parent_reads_split_not_uncategorized(
        self, api_client, db_session, attachments_dir
    ):
        # A split parent's own category is NULL by construction. Without the
        # flag it would read exactly like a row that still needs a category.
        budget, account = await _setup(api_client, db_session)
        groceries, dining = await self._groceries(db_session, budget)
        parent = await self._filed(db_session, budget, account, None, is_split=True)
        for category, amount in ((groceries, "-10.00"), (dining, "-2.50")):
            await create_transaction(
                db_session,
                budget,
                account,
                amount,
                date(2026, 8, 2),
                category=category,
                parent_transaction_id=parent.id,
                approved=False,
                created_via="ai_receipt",
                cleared="uncleared",
            )
        await self._job_for(db_session, budget, parent.id)

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert [self._fields(j) for j in body["jobs"]] == [(None, True)]

    async def test_uncategorized_reads_none_and_not_split(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        txn = await self._filed(db_session, budget, account, None)
        await self._job_for(db_session, budget, txn.id)

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert [self._fields(j) for j in body["jobs"]] == [(None, False)]

    async def test_no_transaction_or_a_deleted_one_reads_none_and_not_split(
        self, api_client, db_session, attachments_dir
    ):
        # The log outlives what it created: both rows still appear, reading
        # a real "nothing" rather than failing validation on a NULL flag.
        budget, account = await _setup(api_client, db_session)
        groceries, _ = await self._groceries(db_session, budget)
        gone = await self._filed(db_session, budget, account, groceries)
        gone.is_deleted = True
        await self._job_for(db_session, budget, gone.id)
        await self._job_for(db_session, budget, None, status="queued")

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert [self._fields(j) for j in body["jobs"]] == [(None, False), (None, False)]

    async def test_a_category_changed_while_waiting_is_served_and_left_unapproved(
        self, api_client, db_session, attachments_dir
    ):
        """The AI Activity picker PATCHes the transaction, the same call the
        register makes. The row must read the new category, stay in "Needs
        you" (changing a category is not approving it), go on the undo stack,
        and leave the model's own pick exactly as the model gave it."""
        budget, account = await _setup(api_client, db_session)
        groceries, dining = await self._groceries(db_session, budget)
        txn = await self._filed(db_session, budget, account, groceries)
        job = await self._job_for(db_session, budget, txn.id, draft_category="Groceries")

        resp = await api_client.patch(
            f"/api/v1/transactions/{txn.id}",
            params={"budget_id": str(budget.id)},
            json={"category_id": str(dining.id)},
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["approved"] is False

        waiting = (
            await api_client.get(f"/api/v1/{budget.id}/ai/jobs", params={"needs_review": "true"})
        ).json()
        [served] = waiting["jobs"]
        assert served["id"] == str(job.id)
        assert self._fields(served) == (str(dining.id), False)
        assert served["needs_review"] is True
        assert served["result"]["draft"]["category"] == "Groceries"

        changes = (
            (
                await db_session.execute(
                    select(ChangeLog).where(
                        ChangeLog.budget_id == budget.id,
                        ChangeLog.entity_type == "transaction",
                        ChangeLog.entity_id == txn.id,
                        ChangeLog.action == "update",
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(changes) == 1
        assert changes[0].before["category_id"] == str(groceries.id)
        assert changes[0].after["category_id"] == str(dining.id)

    async def test_a_category_refused_by_the_server_changes_nothing(
        self, api_client, db_session, attachments_dir
    ):
        # The picker offers only `is_categorizable` envelopes; the server
        # enforces the same rule, so a card's envelope is refused outright.
        budget, account = await _setup(api_client, db_session)
        groceries, _ = await self._groceries(db_session, budget)
        cards = await create_category_group(db_session, budget, "Credit Card Payments")
        envelope = await create_category(db_session, budget, cards, "Sapphire Visa")
        card = await create_account(db_session, budget, "Sapphire Visa", account_type="credit_card")
        envelope.linked_account_id = card.id
        txn = await self._filed(db_session, budget, account, groceries)
        await self._job_for(db_session, budget, txn.id)

        resp = await api_client.patch(
            f"/api/v1/transactions/{txn.id}",
            params={"budget_id": str(budget.id)},
            json={"category_id": str(envelope.id)},
        )
        assert resp.status_code == 400

        body = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert self._fields(body["jobs"][0]) == (str(groceries.id), False)

    async def test_every_mutating_endpoint_serializes_it(
        self, api_client, db_session, attachments_dir
    ):
        # Submit, retry and reprocess each write the job and then serialize it
        # from a fresh read; placing is covered in test_receipt_limbo.py.
        budget, account = await _setup(api_client, db_session)
        groceries, _ = await self._groceries(db_session, budget)

        submitted = (await _submit(api_client, budget, account)).json()
        assert self._fields(submitted) == (None, False)

        txn = await self._filed(db_session, budget, account, groceries)
        failed = await self._job_for(db_session, budget, txn.id, status="error")
        retry = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{failed.id}/retry")
        assert retry.status_code == 200, retry.text
        assert self._fields(retry.json()) == (str(groceries.id), False)

        done = await self._job_for(db_session, budget, txn.id, status="done")
        reprocess = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{done.id}/reprocess")
        assert reprocess.status_code == 200, reprocess.text
        assert self._fields(reprocess.json()) == (str(groceries.id), False)


class TestJobListingAndLifecycle:
    async def test_list_detail_active_count(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        submitted = (await _submit(api_client, budget, account)).json()

        listing = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs")).json()
        assert listing["total_count"] == 1
        assert listing["jobs"][0]["id"] == submitted["id"]

        detail = await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{submitted['id']}")
        assert detail.status_code == 200

        count = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/active-count")).json()
        assert count["count"] == 1

    async def test_jobs_scoped_to_budget(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]

        other = await create_user(db_session, email="other3@example.com")
        foreign_budget = await create_budget(db_session, other)
        for method, url in [
            ("get", f"/api/v1/{foreign_budget.id}/ai/jobs"),
            ("get", f"/api/v1/{foreign_budget.id}/ai/jobs/{job_id}"),
            ("post", f"/api/v1/{foreign_budget.id}/ai/jobs/{job_id}/retry"),
            ("delete", f"/api/v1/{foreign_budget.id}/ai/jobs/{job_id}"),
        ]:
            resp = await getattr(api_client, method)(url)
            assert resp.status_code == 404, f"{method} {url} -> {resp.status_code}"

    async def test_retry_only_from_error(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]

        resp = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/retry")
        assert resp.status_code == 400  # still queued

        job = await db_session.get(AIJob, uuid.UUID(job_id))
        job.status = "error"
        job.attempts = 3
        job.error = "boom"
        await db_session.flush()

        resp = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/retry")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "queued"
        assert body["attempts"] == 0
        assert body["error"] is None

    async def test_delete_removes_job_and_staging(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        body = (await _submit(api_client, budget, account)).json()
        job = await db_session.get(AIJob, uuid.UUID(body["id"]))
        [staged] = [attachments_dir / p for p in job.payload["staged_paths"]]
        assert staged.exists()

        resp = await api_client.delete(f"/api/v1/{budget.id}/ai/jobs/{body['id']}")
        assert resp.status_code == 204
        assert not staged.exists()
        assert await db_session.get(AIJob, uuid.UUID(body["id"])) is None


class TestReprocessRefreshesTheRow:
    """Scan, approve and refile, then Reprocess — through the real endpoints.

    The same row is refreshed: approval never refused it, the approved amount
    and date stand, a payee the new read names replaces the old one, and the
    category the new read cannot resolve is the one the user filed."""

    READ = {
        "payee": "Whole Foods",
        "total": 42.50,
        "date": "2026-08-01",
        "category": "Groceries",
        "confidence": 0.9,
        "memo": None,
        "suggested_split": [],
    }

    async def _run_worker(self, db_session, job_id: str) -> AIJob:
        from igab.tasks.ai_worker import process_one_job

        # What the worker's claim does; `claim_next` compares available_at
        # with the test transaction's own start time, so it cannot see a job
        # queued inside that transaction.
        job = await db_session.get(AIJob, uuid.UUID(job_id))
        job.status = "processing"
        job.attempts = 1
        await db_session.flush()
        await process_one_job(db_session, job)
        assert job.status == "done", job.error
        return job

    async def test_an_approved_row_is_refreshed_in_place(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        from unittest.mock import AsyncMock

        from igab.db.models import Payee, Transaction

        monkeypatch.setattr(
            AIService, "check_vision_support", AsyncMock(return_value=(None, "gemma4", False))
        )
        monkeypatch.setattr(AIService, "is_receipt_image", AsyncMock(return_value=True))
        extract = AsyncMock(return_value=self.READ)
        monkeypatch.setattr(AIService, "extract_receipt", extract)

        budget, account = await _setup(api_client, db_session)
        group = await create_category_group(db_session, budget, "Everyday")
        await create_category(db_session, budget, group, "Groceries")
        household = await create_category(db_session, budget, group, "Household")
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await self._run_worker(db_session, job_id)
        txn_id = job.transaction_id

        refiled = await api_client.patch(
            f"/api/v1/transactions/{txn_id}",
            params={"budget_id": str(budget.id)},
            json={"approved": True, "category_id": str(household.id)},
        )
        assert refiled.status_code == 200, refiled.text

        extract.return_value = {
            **self.READ,
            "payee": "Corner Market",
            "total": 45.00,
            "date": "2026-08-04",
            "category": "Pet Supplies",
        }
        resp = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/reprocess")
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "queued"
        assert resp.json()["transaction_id"] == str(txn_id)

        job = await self._run_worker(db_session, job_id)

        assert job.transaction_id == txn_id
        txn = await db_session.get(Transaction, txn_id)
        await db_session.refresh(txn)
        assert (txn.amount, txn.date) == (Decimal("-42.50"), date(2026, 8, 1))
        assert txn.category_id == household.id
        assert txn.approved is True
        payee = await db_session.get(Payee, txn.payee_id)
        assert payee.name == "Corner Market"
        rows = await db_session.scalar(
            select(func.count())
            .select_from(Transaction)
            .where(Transaction.budget_id == budget.id, Transaction.is_deleted == False)  # noqa: E712
        )
        assert rows == 1


class TestReceiptViews:
    """Several photos of one receipt are views of it, read against each
    other — one job, one transaction, every photo on it. Never one
    transaction per photo."""

    READ = TestReprocessRefreshesTheRow.READ

    def _model(self, monkeypatch, read=None):
        from unittest.mock import AsyncMock

        monkeypatch.setattr(
            AIService, "check_vision_support", AsyncMock(return_value=(None, "gemma4", False))
        )
        monkeypatch.setattr(AIService, "is_receipt_image", AsyncMock(return_value=True))
        extract = AsyncMock(return_value=read or self.READ)
        monkeypatch.setattr(AIService, "extract_receipt", extract)
        return extract

    async def _transactions(self, db_session, budget):
        from igab.db.models import Transaction

        return await db_session.scalar(
            select(func.count())
            .select_from(Transaction)
            .where(Transaction.budget_id == budget.id, Transaction.is_deleted == False)  # noqa: E712
        )

    async def test_several_photos_make_one_job_with_every_photo_staged(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black", "gray"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        assert resp.status_code == 202, resp.text

        jobs = (await db_session.execute(select(AIJob))).scalars().all()
        assert [str(j.id) for j in jobs] == [resp.json()["id"]]
        staged = [attachments_dir / p for p in jobs[0].payload["staged_paths"]]
        # Same name, three files: each photo is kept, none overwrites another.
        assert [p.read_bytes() for p in staged] == [
            tiny_jpeg("white"),
            tiny_jpeg("black"),
            tiny_jpeg("gray"),
        ]

    async def test_more_than_four_photos_are_refused(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black", "gray", "red", "blue"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        assert resp.status_code == 422, resp.text
        assert await db_session.scalar(select(func.count()).select_from(AIJob)) == 0

    async def test_the_status_serves_the_limit_the_server_enforces(
        self, api_client, db_session, attachments_dir
    ):
        # The scan screens offer "One receipt" only up to this number.
        limit = (await api_client.get("/api/v1/ai/status")).json()["receipt_max_views"]
        budget, account = await _setup(api_client, db_session)
        colors = ["white", "black", "gray", "red", "blue", "green"][: limit + 1]

        async def scan(files):
            return await api_client.post(
                f"/api/v1/{budget.id}/ai/receipts",
                files=photos(*files),
                data={"account_id": str(account.id), "client_today": "2026-08-02"},
            )

        assert (await scan(colors)).status_code == 422
        assert (await scan(colors[:limit])).status_code == 202

    async def test_the_same_photo_twice_in_one_scan_is_refused(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "white"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        assert resp.status_code == 409, resp.text
        assert await db_session.scalar(select(func.count()).select_from(AIJob)) == 0

    async def test_two_photos_read_into_one_transaction_with_both_attached(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        extract = self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, resp.json()["id"])

        assert extract.await_count == 2, "each photo is read"
        assert await self._transactions(db_session, budget) == 1
        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job.id}")).json()
        assert len(served["attachment_ids"]) == 2
        listed = (
            await api_client.get(f"/api/v1/transactions/{job.transaction_id}/attachments")
        ).json()
        assert sorted(a["id"] for a in listed) == sorted(served["attachment_ids"])
        assert served["result"]["read"]["views"] == 2
        assert served["result"]["crosscheck"]["confirmed"] is True

    async def test_a_photo_added_to_a_placed_receipt_is_read_then_stored_on_its_row(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        extract = self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        txn_id = job.transaction_id
        first = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        extract.reset_mock()

        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("black")
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["status"] == "queued"
        # Staged like a photo taken at submit: stored once it has been read.
        assert body["attachment_ids"] == first["attachment_ids"]

        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        assert extract.await_count == 2, "the new read uses both photos"
        assert job.transaction_id == txn_id
        assert await self._transactions(db_session, budget) == 1
        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert len(served["attachment_ids"]) == 2
        assert served["attachment_ids"][0] == first["attachment_ids"][0]

    async def test_undo_after_adding_a_photo_takes_that_photo_off(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """⌘Z is LIFO over the change log: adding a photo must be what it
        takes back, not the edit the person made before it."""
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        edited = await api_client.patch(
            f"/api/v1/transactions/{job.transaction_id}",
            params={"budget_id": str(budget.id)},
            json={"memo": "Before the photo"},
        )
        assert edited.status_code == 200, edited.text
        first = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()

        await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("black"))
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        added = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert len(added["attachment_ids"]) == 2
        record = await db_session.scalar(
            select(ChangeLog).where(
                ChangeLog.entity_type == "attachment",
                ChangeLog.entity_id == uuid.UUID(added["attachment_ids"][1]),
            )
        )
        assert record is not None
        assert (record.source, record.user_id) == ("manual", api_client.test_user.id)

        undone = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert undone.status_code == 200, undone.text
        assert (undone.json()["entity_type"], undone.json()["action"]) == ("attachment", "create")
        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert served["attachment_ids"] == first["attachment_ids"]
        txn = (
            await api_client.get(
                f"/api/v1/transactions/{job.transaction_id}", params={"budget_id": str(budget.id)}
            )
        ).json()
        assert txn["memo"] == "Before the photo"

    async def test_an_added_sideways_photo_is_kept_the_way_it_was_read(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        from igab.db.models import TransactionAttachment
        from igab.services.ai_service import ReadMade

        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)

        async def turned(self, file_bytes, image_b64):
            self.last_read = ReadMade(thinking_setting="auto", thinking=None, turned=90)
            return image_b64

        monkeypatch.setattr(AIService, "upright_image", turned)
        buf = BytesIO()
        Image.new("RGB", (160, 80), "black").save(buf, "JPEG")
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views",
            files=[("files", ("image.jpg", buf.getvalue(), "image/jpeg"))],
        )
        assert resp.status_code == 200, resp.text
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)

        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        added = await db_session.get(TransactionAttachment, uuid.UUID(served["attachment_ids"][1]))
        assert Image.open(attachments_dir / added.storage_path).size == (80, 160)

    async def test_a_photo_added_is_kept_when_the_new_read_fails(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        from unittest.mock import AsyncMock

        from igab.tasks.ai_worker import NonRetryableJobError, record_job_failure

        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("black"))
        monkeypatch.setattr(AIService, "is_receipt_image", AsyncMock(return_value=False))

        await record_job_failure(db_session, job, NonRetryableJobError("Not a receipt"))

        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert served["status"] == "error"
        assert len(served["attachment_ids"]) == 2

    async def test_a_deleted_photo_leaves_the_list_and_the_count(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """One rule for "this scan's photos": the one the worker reads and
        the cap counts is the one served."""
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        job_id = resp.json()["id"]
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        both = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert both["views_left"] == 2

        gone = await api_client.delete(f"/api/v1/attachments/{both['attachment_ids'][1]}")
        assert gone.status_code == 204

        served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert served["attachment_ids"] == both["attachment_ids"][:1]
        assert served["views_left"] == 3

    async def test_views_left_is_what_the_endpoint_accepts(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        queued = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert queued["views_left"] == 0, "a scan still being read takes no photos"
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        left = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()["views_left"]
        assert left == 3

        colors = ["black", "gray", "red", "blue"]
        too_many = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos(*colors[: left + 1])
        )
        assert too_many.status_code == 422, too_many.text
        fits = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos(*colors[:left])
        )
        assert fits.status_code == 200, fits.text

    async def test_a_pdf_scan_and_a_description_take_no_photos(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        pdf = AIJob(
            budget_id=budget.id,
            kind="receipt",
            status="done",
            payload={"content_type": "application/pdf", "staged_paths": []},
        )
        described = AIJob(budget_id=budget.id, kind="nl_parse", status="done", payload={})
        db_session.add_all([pdf, described])
        await db_session.flush()

        for job in (pdf, described):
            served = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job.id}")).json()
            assert served["views_left"] == 0
            resp = await api_client.post(
                f"/api/v1/{budget.id}/ai/jobs/{job.id}/views", files=photos("white")
            )
            assert resp.status_code == 422, resp.text

    async def _run_unplaced(self, db_session, job_id: str) -> AIJob:
        from igab.tasks.ai_worker import process_one_job

        job = await db_session.get(AIJob, uuid.UUID(job_id))
        job.status = "processing"
        job.attempts = 1
        await db_session.flush()
        await process_one_job(db_session, job)
        assert job.status == "unplaced", job.error
        return job

    async def test_photos_added_to_a_waiting_receipt_are_staged_up_to_the_cap(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """An unplaced scan has no row: its photos are only staged, and the
        cap counts them all the same."""
        self._model(monkeypatch)
        budget, _ = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black"),
            data={"client_today": "2026-08-02"},
        )
        job_id = resp.json()["id"]
        await self._run_unplaced(db_session, job_id)
        waiting = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert (waiting["attachment_ids"], waiting["views_left"]) == ([], 2)

        too_many = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("gray", "red", "blue")
        )
        assert too_many.status_code == 422, too_many.text
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("gray", "red")
        )
        assert resp.status_code == 200, resp.text
        job = await self._run_unplaced(db_session, job_id)
        staged = [attachments_dir / p for p in job.payload["staged_paths"]]
        assert [p.read_bytes() for p in staged] == [
            tiny_jpeg(c) for c in ("white", "black", "gray", "red")
        ]
        full = (await api_client.get(f"/api/v1/{budget.id}/ai/jobs/{job_id}")).json()
        assert full["views_left"] == 0
        refused = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("blue")
        )
        assert refused.status_code == 422, refused.text

    async def test_the_same_photo_is_refused_after_its_row_was_deleted(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        """The stored copy is a WebP re-encode; the scan's own photos are
        known by the hash of the bytes that came in. Read twice, one photo
        would confirm itself."""
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)
        deleted = await api_client.delete(
            f"/api/v1/transactions/{job.transaction_id}", params={"budget_id": str(budget.id)}
        )
        assert deleted.status_code in (200, 204), deleted.text

        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("white")
        )
        assert resp.status_code == 409, resp.text

    async def test_bytes_that_are_not_a_picture_are_refused(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        junk = [("files", ("image.jpg", b"not a picture", "image/jpeg"))]
        submitted = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=junk,
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        assert submitted.status_code == 400, submitted.text
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)

        resp = await api_client.post(f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=junk)
        assert resp.status_code == 400, resp.text
        assert "Unreadable file" in resp.json()["detail"]

    async def test_a_bundle_from_before_the_deploy_still_sends_one_file(
        self, api_client, db_session, attachments_dir
    ):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files={"file": ("receipt.jpg", tiny_jpeg(), "image/jpeg")},
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        assert resp.status_code == 202, resp.text
        job = await db_session.get(AIJob, uuid.UUID(resp.json()["id"]))
        assert len(job.payload["staged_paths"]) == 1

    async def test_a_photo_already_on_the_receipt_is_refused(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        job_id = (await _submit(api_client, budget, account)).json()["id"]
        job = await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)

        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("white")
        )
        assert resp.status_code == 409, resp.text
        assert resp.json()["detail"]["transaction_id"] == str(job.transaction_id)
        assert (await db_session.get(AIJob, job.id)).status == "done"

    async def test_a_receipt_tops_out_at_four_photos(
        self, api_client, db_session, attachments_dir, monkeypatch
    ):
        self._model(monkeypatch)
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files=photos("white", "black", "gray"),
            data={"account_id": str(account.id), "client_today": "2026-08-02"},
        )
        job_id = resp.json()["id"]
        await TestReprocessRefreshesTheRow()._run_worker(db_session, job_id)

        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/jobs/{job_id}/views", files=photos("red", "blue")
        )
        assert resp.status_code == 422, resp.text


class TestProvenanceOnCreate:
    """Every AI row is made by the worker now — a description is queued like a
    receipt — so a person's create never carries AI provenance, however it
    asks. `ai_job_id` was the old hand-off from the synchronous parse."""

    async def test_an_ai_job_id_is_not_a_request_field(self, api_client, db_session):
        budget, account = await _setup(api_client, db_session)
        job = AIJob(budget_id=budget.id, kind="nl_parse", status="done", payload={"text": "x"})
        db_session.add(job)
        await db_session.flush()
        resp = await api_client.post(
            f"/api/v1/{budget.id}/transactions",
            json={
                "account_id": str(account.id),
                "date": "2026-08-02",
                "amount": "-5.50",
                "ai_job_id": str(job.id),
            },
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["created_via"] == "manual"
        await db_session.refresh(job)
        assert job.transaction_id is None

    async def test_created_via_not_settable_directly(self, api_client, db_session):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/transactions",
            json={
                "account_id": str(account.id),
                "date": "2026-08-02",
                "amount": "-5.50",
                "created_via": "ai_receipt",  # ignored — not a request field
            },
        )
        assert resp.status_code == 201
        # Not the client's value — the server stamps the origin itself.
        assert resp.json()["created_via"] == "manual"


class TestHasAttachmentFilter:
    async def test_budget_listing_filters_by_attachment(self, api_client, db_session):
        from datetime import date

        from igab.db.models import TransactionAttachment

        budget, account = await _setup(api_client, db_session)
        with_att = await create_transaction(db_session, budget, account, "-10.00", date(2026, 8, 1))
        without_att = await create_transaction(
            db_session, budget, account, "-20.00", date(2026, 8, 1)
        )
        db_session.add(
            TransactionAttachment(
                transaction_id=with_att.id,
                filename="x.webp",
                original_filename="x.jpg",
                content_type="image/webp",
                file_size=10,
                storage_path=f"2026/08/01/{with_att.id}/x.webp",
            )
        )
        await db_session.flush()

        both = (await api_client.get(f"/api/v1/{budget.id}/transactions")).json()
        assert both["total_count"] == 2

        with_only = (
            await api_client.get(f"/api/v1/{budget.id}/transactions?has_attachment=true")
        ).json()
        assert with_only["total_count"] == 1
        assert with_only["transactions"][0]["id"] == str(with_att.id)

        without_only = (
            await api_client.get(f"/api/v1/{budget.id}/transactions?has_attachment=false")
        ).json()
        assert without_only["total_count"] == 1
        assert without_only["transactions"][0]["id"] == str(without_att.id)

    async def test_account_listing_filters_by_attachment(self, api_client, db_session):
        from datetime import date

        from igab.db.models import TransactionAttachment

        budget, account = await _setup(api_client, db_session)
        with_att = await create_transaction(db_session, budget, account, "-10.00", date(2026, 8, 1))
        await create_transaction(db_session, budget, account, "-20.00", date(2026, 8, 1))
        db_session.add(
            TransactionAttachment(
                transaction_id=with_att.id,
                filename="y.webp",
                original_filename="y.jpg",
                content_type="image/webp",
                file_size=10,
                storage_path=f"2026/08/01/{with_att.id}/y.webp",
            )
        )
        await db_session.flush()

        rows = (
            await api_client.get(f"/api/v1/accounts/{account.id}/transactions?has_attachment=true")
        ).json()
        assert [r["id"] for r in rows] == [str(with_att.id)]


class TestPDFAttachments:
    def make_pdf(self) -> bytes:
        import pymupdf

        doc = pymupdf.open()
        page = doc.new_page()
        page.insert_text((72, 72), "TOTAL $9.99")
        data = doc.tobytes()
        doc.close()
        return data

    async def test_upload_and_serve_pdf_attachment(self, api_client, db_session, attachments_dir):
        from datetime import date

        budget, account = await _setup(api_client, db_session)
        txn = await create_transaction(db_session, budget, account, "-9.99", date(2026, 8, 1))

        resp = await api_client.post(
            f"/api/v1/transactions/{txn.id}/attachments",
            files={"file": ("bill.pdf", self.make_pdf(), "application/pdf")},
        )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["content_type"] == "application/pdf"
        assert body["filename"].endswith(".pdf")

        full = await api_client.get(f"/api/v1/attachments/{body['id']}")
        assert full.status_code == 200
        assert full.headers["content-type"] == "application/pdf"
        assert full.content[:5] == b"%PDF-"

        thumb = await api_client.get(f"/api/v1/attachments/{body['id']}?thumbnail=true")
        assert thumb.status_code == 200
        assert thumb.headers["content-type"] == "image/webp"

    async def test_upload_is_filed_under_the_uploaders_day(
        self, api_client, db_session, attachments_dir
    ):
        """The browser's `client_today`, not the row's date (a scan's guess)
        and not the server's UTC day."""
        from datetime import date

        budget, account = await _setup(api_client, db_session)
        txn = await create_transaction(db_session, budget, account, "-9.99", date(2024, 3, 10))
        resp = await api_client.post(
            f"/api/v1/transactions/{txn.id}/attachments",
            files={"file": ("r.jpg", tiny_jpeg(), "image/jpeg")},
            data={"client_today": "2026-11-16"},
        )
        assert resp.status_code == 201, resp.text
        assert (attachments_dir / "2026" / "11" / "16" / str(txn.id)).is_dir()

    async def test_corrupt_pdf_rejected(self, api_client, db_session, attachments_dir):
        from datetime import date

        budget, account = await _setup(api_client, db_session)
        txn = await create_transaction(db_session, budget, account, "-9.99", date(2026, 8, 1))
        resp = await api_client.post(
            f"/api/v1/transactions/{txn.id}/attachments",
            files={"file": ("bad.pdf", b"%PDF-1.4 garbage", "application/pdf")},
        )
        assert resp.status_code >= 400

    async def test_submit_pdf_receipt_accepted(self, api_client, db_session, attachments_dir):
        budget, account = await _setup(api_client, db_session)
        resp = await api_client.post(
            f"/api/v1/{budget.id}/ai/receipts",
            files={"files": ("bill.pdf", self.make_pdf(), "application/pdf")},
            data={"account_id": str(account.id)},
        )
        assert resp.status_code == 202, resp.text


class TestAttachmentPathStability:
    async def test_date_edit_does_not_orphan_file(self, api_client, db_session, attachments_dir):
        """The pre-existing path bug: files were located by re-deriving the
        path from txn.date. With storage_path recorded at upload, editing the
        date must not break downloads."""
        from datetime import date

        from igab.repositories.attachment_repo import AttachmentRepository
        from igab.services.attachment_service import AttachmentService

        budget, account = await _setup(api_client, db_session)
        txn = await create_transaction(db_session, budget, account, "-10.00", date(2026, 8, 1))

        svc = AttachmentService(AttachmentRepository(db_session))
        attachment = await svc.upload(txn, tiny_jpeg(), "r.jpg", "image/jpeg")
        original_path = svc.get_file_path(attachment, txn)
        assert original_path.exists()

        txn.date = date(2026, 7, 15)  # simulate post-attach date correction
        await db_session.flush()
        assert svc.get_file_path(attachment, txn) == original_path
        assert svc.get_file_path(attachment, txn).exists()
