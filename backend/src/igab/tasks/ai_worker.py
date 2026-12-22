"""In-process asyncio worker for the ai_jobs queue.

A single long-lived loop (not an APScheduler job — the scheduler keeps its
cron work) claims queued jobs one at a time and processes them. Local Ollama
serializes inference anyway, so sequential processing wastes nothing; the
FOR UPDATE SKIP LOCKED claim in the repo keeps the door open for concurrency
later.

Jobs live in Postgres, so restarts lose nothing: startup_recovery() resets
rows stuck in 'processing' by a crash and the loop picks up queued work.
"""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai.context import debug_view
from igab.ai.failure_text import AI_SETTINGS, NonRetryableJobError, explain_failure
from igab.ai.reply_json import ReplyCutShort
from igab.config import settings as app_settings
from igab.db.models import AIJob, Transaction
from igab.domain.exceptions import InvariantViolation
from igab.domain.receipt_crosscheck import MAX_VIEWS

# Where a receipt lands, and the stub a failed one becomes, live with the rest
# of placement; FAILURE_STUB_MEMO is re-exported for callers that name it here.
from igab.domain.receipt_fields import (
    CREATED_VIA,
    FAILURE_STUB_MEMO,  # noqa: F401
)
from igab.services.receipt_placement import UNPLACED

if TYPE_CHECKING:
    from igab.services.ai_draft_service import AIDraft
    from igab.services.ai_service import ReadMade

logger = logging.getLogger(__name__)

RETRY_BASE_DELAY_S = 30
POLL_INTERVAL_S = 15
SHUTDOWN_GRACE_S = 10


def _attach_ai_debug(exc: Exception, ai) -> None:
    """Ride the model-call evidence on the exception itself. Everything
    assigned to the job in the processing session is rolled back on failure,
    and record_job_failure runs in a fresh session — the exception is the
    only bridge across. Without this a failed extraction kept no prompt and
    no response, making "structured output issue or something else?"
    unanswerable.

    The evidence comes from the gateway's record of the call, which is the
    same object the call log stores. The worker used to assemble its own copy
    from fields on AIService; two captures of one call is one too many."""
    if ai.last_read:
        setattr(exc, "ai_read", ai.last_read.as_json())  # noqa: B010
    debug = debug_view(ai.gateway.last_result)
    if debug:
        # setattr, not attribute syntax: the payload rides on arbitrary
        # exception types and ty rejects the unresolved attribute.
        setattr(exc, "ai_debug", debug)  # noqa: B010


def staging_dir(job_id: uuid.UUID) -> Path:
    return Path(app_settings.ATTACHMENTS_DIR) / "ai_staging" / str(job_id)


def staged_images(job: AIJob) -> list[Path]:
    """The job's staged receipt photos still on disk, in order. Placing the
    receipt stores them on its row and removes the staging directory."""
    root = Path(app_settings.ATTACHMENTS_DIR)
    paths = [root / rel for rel in (job.payload or {}).get("staged_paths") or []]
    return [path for path in paths if path.exists()]


@dataclass
class ViewImage:
    """One photo of a receipt, as the worker reads it: stored on the
    receipt's row already (`attachment_id`), or staged and stored when the
    receipt is placed."""

    data: bytes
    filename: str
    attachment_id: uuid.UUID | None = None
    #: Degrees the photo was turned to be read (`AIService.upright_image`);
    #: a copy stored now is turned the same way.
    turn: int = 0


#: A job no longer being read: the statuses Reprocess, and adding a photo,
#: start from.
FINISHED_STATUSES = ("done", "error", UNPLACED)
PDF = "application/pdf"
#: payload key: who added the photos staged on a receipt already on its row.
#: Storing them there is that person's act (`finish_placement`).
VIEWS_ADDED_BY = "views_added_by"


def views_left(job: AIJob) -> int:
    """How many more photos this scan takes: the one rule `/views` accepts
    and refuses by, and served so the review offers "Add a photo" by it.

    0 for anything but a finished receipt, and for a PDF (the whole
    document, read on its own). Otherwise `MAX_VIEWS` less every photo it
    has: the ones on its row (`AIJob.attachment_ids`, so the job must come
    through `AIJobRepository.with_review`) and the ones still staged."""
    if job.kind != "receipt" or job.status not in FINISHED_STATUSES:
        return 0
    if (job.payload or {}).get("content_type") == PDF:
        return 0
    return max(0, MAX_VIEWS - len(job.attachment_ids) - len(staged_images(job)))


def staged_views(job: AIJob) -> list[ViewImage]:
    return [ViewImage(path.read_bytes(), path.name) for path in staged_images(job)]


async def view_images(session: AsyncSession, job: AIJob) -> list[ViewImage]:
    """Every photo of the job's receipt that can still be read: the ones on
    its row, then any staged since. A retry after a terminal failure finds
    staging consumed and reads the stored copies instead."""
    from igab.repositories.ai_job_repo import AIJobRepository
    from igab.repositories.attachment_repo import AttachmentRepository

    repo = AttachmentRepository(session)
    images: list[ViewImage] = []
    for attachment_id in await AIJobRepository(session).view_attachment_ids(job.id):
        attachment = await repo.get_by_id(attachment_id)
        if attachment is None or not attachment.storage_path:
            continue
        stored = Path(app_settings.ATTACHMENTS_DIR) / attachment.storage_path
        if stored.exists():
            images.append(
                ViewImage(stored.read_bytes(), attachment.original_filename, attachment_id)
            )
    return images + staged_views(job)


def cleanup_staging(job_id: uuid.UUID) -> None:
    shutil.rmtree(staging_dir(job_id), ignore_errors=True)


def _is_retryable(exc: Exception) -> bool:
    if isinstance(exc, NonRetryableJobError):
        return False
    # Cut short by an output cap, the deadline or a loop: the same call stops
    # the same way again. Retrying this is how one long receipt held the
    # model for 15 minutes.
    if isinstance(exc, ReplyCutShort):
        return False
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code >= 500
    if isinstance(exc, httpx.TransportError):  # timeouts, connect errors, etc.
        return True
    # Model output quality: bad JSON, an extraction that failed validation
    # (zero total, garbage amount), or an Ollama 200 whose body lacked the
    # expected keys (KeyError/TypeError). All non-deterministic — worth
    # another attempt.
    if isinstance(exc, (json.JSONDecodeError, ValueError, InvariantViolation)):
        return True
    if isinstance(exc, (KeyError, TypeError)):
        return True
    return False


def _build_services(session: AsyncSession):
    from igab.repositories.ai_job_repo import AIJobRepository
    from igab.repositories.attachment_repo import AttachmentRepository
    from igab.repositories.settings_repo import SettingsRepository
    from igab.services.ai_draft_service import AIDraftService
    from igab.services.ai_service import AIService
    from igab.services.attachment_service import AttachmentService
    from igab.services.settings_service import SettingsService
    from igab.services.transaction_service import build_transaction_service

    txn_svc = build_transaction_service(session)
    return {
        "ai": AIService(session, SettingsService(SettingsRepository(session))),
        "transactions": txn_svc,
        "drafts": AIDraftService(txn_svc),
        "attachments": AttachmentService(AttachmentRepository(session)),
        "jobs": AIJobRepository(session),
    }


async def process_one_job(session: AsyncSession, job: AIJob) -> None:
    """Process a claimed job in the given session. Raises on failure; the
    caller decides retry vs terminal. Standalone so tests can drive it
    directly without the loop."""
    if job.kind == "receipt":
        await _process_receipt(session, job)
    elif job.kind == "nl_parse":
        await _process_description(session, job)
    else:
        raise NonRetryableJobError(f"Job kind '{job.kind}' has no async processor")


async def _process_receipt(session: AsyncSession, job: AIJob) -> None:
    """Read every photo of the receipt, and place the one receipt they show.

    Each photo is read with the same single-image read as always; several
    photos are views of one receipt, compared field by field
    (`ai_draft_service.merge_views`). A photo that cannot be read — not a
    receipt, or a reply the draft cannot be made from — is skipped while
    another photo reads; when none does, the first photo's failure is the
    job's, exactly as a single photo fails."""
    from igab.services.ai_draft_service import merge_views

    images = await view_images(session, job)
    if not images:
        raise NonRetryableJobError(
            "The receipt image is missing.",
            next_step="Enter the details yourself, or scan the receipt again.",
        )

    svcs = _build_services(session)
    account_id = await _job_account(svcs, job)

    supported, model, from_override = await svcs["ai"].check_vision_support()
    job.model = model  # Record which model processed this job
    if supported is False:
        # Name where the model came from: "set a vision model" is the wrong
        # advice when the real fix is changing the main model.
        if from_override:
            msg = f"Your vision override '{model}' does not support vision."
            step = "Pick a vision-capable model for the override."
        else:
            msg = f"Your main model '{model}' does not support vision."
            step = (
                "No vision override is set, so scans use the main model. Pick a"
                " vision-capable main model, or set a vision override."
            )
        raise NonRetryableJobError(msg, model=model, next_step=step, settings=AI_SETTINGS)

    client_today = _client_today(job)
    categories = await svcs["transactions"].category_repo.get_fileable_with_group_names(
        job.budget_id
    )
    category_names = [(cat.name, group) for cat, group in categories]

    reads: list[_PhotoRead] = []
    first_failure: Exception | None = None
    for image in images:
        try:
            reads.append(await _read_view(svcs, job, image, client_today, category_names))
        except httpx.HTTPError:
            raise  # the model host, not the photo: every view would fail the same way
        except Exception as exc:
            if len(images) == 1:
                raise
            first_failure = first_failure or exc
    if not reads:
        assert first_failure is not None
        raise first_failure

    draft, check = merge_views([r.draft for r in reads])
    draft = await svcs["drafts"].second_opinion(job.budget_id, draft)
    chosen = reads[check.chosen]
    views = {"views": len(images)}
    if len(reads) < len(images):
        views["views_skipped"] = len(images) - len(reads)
    await _place(
        session,
        svcs,
        job,
        draft,
        account_id,
        images,
        read=chosen.read,
        debug=chosen.debug,
        extra={
            "read": views,
            **({"crosscheck": check.as_json()} if len(reads) > 1 else {}),
        },
    )


@dataclass
class _PhotoRead:
    """One photo's draft, and how it was made — the review shows the read
    of the view the receipt's line items came from."""

    draft: AIDraft
    read: ReadMade | None
    debug: dict


async def _read_view(
    svcs: dict,
    job: AIJob,
    image: ViewImage,
    client_today: date,
    category_names: list[tuple[str, str | None]],
) -> _PhotoRead:
    """The single-image read: gate, upright, extract, parse."""
    from igab.services.ai_draft_service import parse_extraction
    from igab.services.ai_service import prepare_image_for_model

    image_b64 = prepare_image_for_model(image.data)

    # Cheap gate before the expensive structured extraction: a photo of the
    # dog isn't a receipt. Not-a-receipt is terminal — the failure path still
    # creates the $0 stub with the image so the user can decide.
    # Inconclusive (None) proceeds: the gate must never block a real receipt.
    if await svcs["ai"].is_receipt_image(image_b64) is False:
        raise NonRetryableJobError(
            "The image doesn't appear to be a receipt.",
            next_step="It's attached to an empty transaction — fill it in if it is one,"
            " or delete it.",
        )
    # A photo the gate saw as sideways or upside down is turned before it is
    # read; the record of it goes on the job with the rest of the read.
    image_b64 = await svcs["ai"].upright_image(image.data, image_b64)

    try:
        raw = await svcs["ai"].extract_receipt(job.budget_id, image_b64, client_today)
    except Exception as exc:
        _attach_ai_debug(exc, svcs["ai"])
        raise
    finally:
        # Success path only — on failure this in-session write is rolled back
        # and record_job_failure re-persists the payload from the exception.
        debug = debug_view(svcs["ai"].gateway.last_result)
        if debug:
            job.result = {"request": debug["request"]}

    try:
        draft = parse_extraction(
            raw, kind="receipt", client_today=client_today, category_names=category_names
        )
    except Exception as exc:
        _attach_ai_debug(exc, svcs["ai"])
        raise
    read = svcs["ai"].last_read
    image.turn = read.turned if read else 0
    return _PhotoRead(draft, read, debug)


async def _process_description(session: AsyncSession, job: AIJob) -> None:
    """A typed or dictated description, read into a transaction.

    Queued like a receipt, so nobody waits on the model at a checkout: the
    words are handed off and the row arrives for review. No account, and it
    waits unplaced like a scan with none — there is no card ending in words
    to place it by."""
    from igab.services.ai_draft_service import parse_extraction

    text = ((job.payload or {}).get("text") or "").strip()
    if not text:
        raise NonRetryableJobError(
            "The description is empty.", next_step="Type what you bought, then try again."
        )

    svcs = _build_services(session)
    account_id = await _job_account(svcs, job)
    client_today = _client_today(job)
    try:
        raw = await svcs["ai"].parse_nl_transaction(job.budget_id, text, client_today)
    except Exception as exc:
        _attach_ai_debug(exc, svcs["ai"])
        raise
    finally:
        debug = debug_view(svcs["ai"].gateway.last_result)
        if debug:
            job.result = {"request": debug["request"]}
    last = svcs["ai"].gateway.last_result
    if last is not None:
        job.model = last.model  # which model read it, as a receipt records

    categories = await svcs["transactions"].category_repo.get_fileable_with_group_names(
        job.budget_id
    )
    try:
        draft = parse_extraction(
            raw,
            kind="nl_parse",
            client_today=client_today,
            category_names=[(cat.name, group) for cat, group in categories],
        )
    except Exception as exc:
        _attach_ai_debug(exc, svcs["ai"])
        raise
    await _place(
        session,
        svcs,
        job,
        draft,
        account_id,
        [],
        read=svcs["ai"].last_read,
        debug=debug_view(svcs["ai"].gateway.last_result),
    )


async def _job_account(svcs: dict, job: AIJob) -> uuid.UUID | None:
    """The account the job was submitted against, or None: a job may come
    with none, and then waits, unplaced, until the card on the receipt or a
    person says where it goes (receipt_placement)."""
    payload = job.payload or {}
    account_id = uuid.UUID(payload["account_id"]) if payload.get("account_id") else None
    if account_id is not None:
        account = await svcs["transactions"].account_repo.get(account_id)
        if account is None or str(account.budget_id) != str(job.budget_id):
            raise NonRetryableJobError(
                "The account for this entry no longer exists.",
                next_step="Enter it yourself in another account.",
            )
    return account_id


def _client_today(job: AIJob) -> date:
    payload = job.payload or {}
    if payload.get("client_today"):
        return date.fromisoformat(payload["client_today"])
    return datetime.now(UTC).date()


async def _place(
    session: AsyncSession,
    svcs: dict,
    job: AIJob,
    draft,
    account_id: uuid.UUID | None,
    images: Sequence[ViewImage],
    *,
    read: ReadMade | None,
    debug: dict,
    extra: dict | None = None,
) -> None:
    """Where a read lands — one path for every job kind: refresh the row a
    prior run made, place by the card that paid, wait unplaced, or create.

    `read` and `debug`: how the read the draft came from was made, and its
    call; `extra` adds to the result (a receipt's views and crosscheck)."""
    from igab.services.ai_draft_service import draft_result_json
    from igab.services.receipt_placement import (
        attach_to,
        bank_match,
        card_account,
        create_in,
        entered_already,
    )

    txn: Transaction | None = None
    if job.transaction_id is not None:
        # A prior run already produced a transaction (failure stub, a done
        # job being reprocessed, or the bank row it was put on): refresh it
        # in place — the same row, never a second one.
        txn = await _apply_draft_to_existing(svcs, job, draft)
        if txn is None:
            # The transaction was deleted since — start over with a fresh one.
            # The old photos belong to the deleted row, so store them again.
            job.transaction_id = None
            await svcs["jobs"].clear_views(job.id)
            for image in images:
                image.attachment_id = None
            # Added to a row that is gone: they go on the new one with the
            # rest, made by this read, not by the person.
            job.payload = {k: v for k, v in (job.payload or {}).items() if k != VIEWS_ADDED_BY}
    result = draft_result_json(draft)
    # Raw response on success too: "extraction" is the parsed object, and a
    # thinking transcript exists only here.
    result.update(debug)
    extra = extra or {}
    result["read"] = {
        **_read_record(job, read.as_json() if read else None),
        **extra.get("read", {}),
    }
    result.update({k: v for k, v in extra.items() if k != "read"})

    if txn is None:
        # The card that paid decides, when it is on file — over no account,
        # and over the one the scan was submitted against: an ending belongs
        # to one account, so a receipt paid with it is that account's, and
        # the scan sitting in the account picked before the photo is the
        # mistake (the review used to only offer the move). The move is
        # recorded for the AI activity card. The bank's own row, if it has
        # already arrived, takes the receipt rather than a duplicate beside it.
        card = await card_account(session, job.budget_id, draft.card_last4)
        if card is not None and card.id != account_id:
            result["placed_by"] = "card_ending"
            if account_id is not None:
                result["account_switched"] = {
                    "from_account_id": str(account_id),
                    "to_account_id": str(card.id),
                    "card_last4": draft.card_last4,
                }
            match = await bank_match(
                session, job.budget_id, draft.amount, draft.date, account_id=card.id
            )
            if match is not None:
                await attach_to(svcs, job, match, draft)
                txn = match
            else:
                account_id = card.id
    if txn is None and account_id is None:
        job.result = result
        job.status = UNPLACED
        job.error = None
        job.finished_at = datetime.now(UTC)
        session.add(job)
        await session.flush()
        return  # the image stays staged until the receipt is placed
    if txn is None:
        assert account_id is not None
        txn = await create_in(svcs, job, account_id, draft)

    if job.kind == "receipt" and txn.created_via in CREATED_VIA.values():
        # The scan sits on its own row: say so if the receipt looks entered
        # already. A scan put on the bank's row cannot be a second copy.
        twin = await entered_already(
            session, job.budget_id, txn.account_id, txn.amount, txn.date, besides=txn.id
        )
        if twin is not None:
            result["already_entered"] = {
                "transaction_id": str(twin.id),
                "account_id": str(twin.account_id),
                "date": twin.date.isoformat(),
            }
    await finish_placement(svcs, job, txn, images)
    job.result = result
    job.status = "done"
    job.error = None
    session.add(job)
    await session.flush()


async def finish_placement(
    svcs: dict, job: AIJob, txn: Transaction, images: Sequence[ViewImage]
) -> None:
    """The receipt's photos go on its row, and the job points at them.
    Shared by extraction, by a failed read of photos added to a row, and by
    a person placing a waiting entry later. A description has no image, so
    only the pointer is written.

    Only the photos not yet stored are stored, each turned as it was turned
    to be read (`ViewImage.turn`) — the picture in the review is the one the
    model saw. A copy stored by an earlier run was already turned, or a
    person has since.

    Photos a person added to a receipt already on its row (`VIEWS_ADDED_BY`)
    are recorded as that person's, like any attachment they upload, so ⌘Z
    after "Add a photo" takes the photo back off."""
    from igab.services.change_log import ChangeRecorder, snapshot

    payload = job.payload or {}
    added_by = payload.get(VIEWS_ADDED_BY)
    recorder = ChangeRecorder(svcs["attachments"].repo.session)
    recorder.actor_user_id = uuid.UUID(added_by) if added_by else None
    for image in images:
        if image.attachment_id is not None:
            continue
        attachment = await svcs["attachments"].upload(
            txn,
            image.data,
            image.filename,
            payload.get("content_type") or "image/jpeg",
            client_today=_client_today(job),
        )
        if image.turn and attachment.content_type != PDF:
            attachment = await svcs["attachments"].rotate(attachment, txn, image.turn)
        image.attachment_id = attachment.id
        await svcs["jobs"].add_view(job.id, attachment.id)
        if added_by:
            await recorder.record(
                budget_id=txn.budget_id,
                entity_type="attachment",
                entity_id=attachment.id,
                action="create",
                after=snapshot("attachment", attachment),
            )
    if added_by:
        job.payload = {k: v for k, v in payload.items() if k != VIEWS_ADDED_BY}
    job.transaction_id = txn.id
    job.finished_at = datetime.now(UTC)
    cleanup_staging(job.id)


async def _apply_draft_to_existing(svcs: dict, job: AIJob, draft) -> Transaction | None:
    """Refresh the job's existing transaction (a failure stub, the result of
    a done job being reprocessed, or the bank row the receipt was put on)
    with a freshly extracted draft.

    Returns None when the transaction was deleted so the caller can create a
    replacement. Otherwise the row is refreshed in place, approved or not,
    under `domain.receipt_fields`: the date and amount move only on the
    scan's own unconfirmed row — a bank row or a confirmed one keeps the
    bank's — and anything the new read cannot resolve keeps the row's own.
    Approval is left as it is."""
    from igab.services.receipt_placement import apply_read

    txn = await svcs["transactions"].transaction_repo.get(job.transaction_id)
    if txn is None:
        return None
    return await apply_read(svcs, job, txn, draft, refresh=True)


def _read_record(job: AIJob, read: dict | None) -> dict:
    """How the job's read was made — the facts the review words as "what
    differed from the default": which attempt this was, the Thinking setting,
    whether the call thought, and whether it fell back to not thinking."""
    return {**(read or {}), "attempt": job.attempts, "max_attempts": job.max_attempts}


async def record_job_failure(session: AsyncSession, job: AIJob, exc: Exception) -> None:
    """Retry with backoff when the error is transient and attempts remain;
    otherwise terminal — the $0 stub keeps the receipt or description
    reachable."""
    ai_debug = getattr(exc, "ai_debug", None)
    ai_read = getattr(exc, "ai_read", None)
    will_retry = _is_retryable(exc) and job.attempts < job.max_attempts
    failure = explain_failure(exc, job.kind, ai_debug, ai_read, will_retry=will_retry)
    # Read by a person: `error` is the one-line form, and `result.failure`
    # the layered one the page shows (headline, next step, technical).
    job.error = failure.sentence()
    # The processing session rolled back, taking any job.model assignment with
    # it — restore it here so failed jobs still say which model ran.
    failed_model = getattr(exc, "model", None)
    if failed_model:
        job.model = failed_model
    # Same rollback story for the model-call evidence: re-persist the prompt
    # and raw response the exception carried out of the dead session.
    job.result = {
        **(ai_debug or job.result or {}),
        "failure": failure.as_json(),
        "read": _read_record(job, ai_read),
    }
    if will_retry:
        job.status = "queued"
        delay = RETRY_BASE_DELAY_S * (2 ** (job.attempts - 1))
        job.available_at = datetime.now(UTC) + timedelta(seconds=delay)
    else:
        job.status = "error"
        job.finished_at = datetime.now(UTC)
        if job.kind in CREATED_VIA:
            try:
                await _create_failure_stub(session, job)
            except Exception:
                logger.exception("ai_worker: failure stub creation failed for %s", job.id)
    session.add(job)
    await session.flush()


async def _create_failure_stub(session: AsyncSession, job: AIJob) -> None:
    """Terminal failure: still create a $0 needs-review transaction — with
    the image attached, for a receipt — so the entry is never stranded and
    the user can finish it by hand in the review modal. One with no account
    has nowhere to put one: it waits, unplaced, and placing it makes the
    stub then. One already on a row keeps it, and any photos added to it
    since go on it."""
    from igab.services.receipt_placement import create_in, open_account

    if job.transaction_id is not None:
        # Photos added to a receipt already on its row stay on it whatever
        # their read made of them: stored, unturned, as a stub's would be.
        svcs = _build_services(session)
        txn = await svcs["transactions"].transaction_repo.get(job.transaction_id)
        staged = staged_views(job)
        if txn is not None and staged:
            await finish_placement(svcs, job, txn, staged)
            session.add(job)
            await session.flush()
        return
    payload = job.payload or {}
    account = (
        await open_account(session, job.budget_id, uuid.UUID(payload["account_id"]))
        if payload.get("account_id")
        else None
    )
    if account is None:
        # No account, or one closed or deleted since: nothing to hang the
        # stub on, so the receipt waits for a person to choose one.
        job.status = UNPLACED
        session.add(job)
        await session.flush()
        return
    svcs = _build_services(session)
    txn = await create_in(svcs, job, account.id, None)
    job.transaction_id = txn.id
    await finish_placement(svcs, job, txn, staged_views(job))
    session.add(job)
    await session.flush()


class AIJobWorker:
    def __init__(self) -> None:
        self._task: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._stop = asyncio.Event()

    def notify(self) -> None:
        """Wake the loop — called by submit/retry endpoints after commit."""
        self._wake.set()

    async def startup_recovery(self) -> None:
        from igab.db.session import AsyncSessionLocal
        from igab.repositories.ai_job_repo import AIJobRepository

        async with AsyncSessionLocal() as session:
            try:
                count = await AIJobRepository(session).reset_stale_processing()
                await session.commit()
                if count:
                    logger.info("ai_worker: re-queued %d stale processing job(s)", count)
            except Exception:
                await session.rollback()
                logger.exception("ai_worker: startup recovery failed")

    def start(self) -> None:
        self._stop.clear()
        self._task = asyncio.create_task(self._run(), name="ai-job-worker")

    async def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._task is not None:
            try:
                await asyncio.wait_for(self._task, timeout=SHUTDOWN_GRACE_S)
            except (TimeoutError, asyncio.CancelledError):
                self._task.cancel()
                await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    async def _run(self) -> None:
        while not self._stop.is_set():
            try:
                await asyncio.wait_for(self._wake.wait(), timeout=POLL_INTERVAL_S)
            except TimeoutError:
                pass
            self._wake.clear()
            if self._stop.is_set():
                break
            try:
                await self._drain()
            except Exception:
                # The loop must survive anything — errors are recorded per-job.
                logger.exception("ai_worker: drain crashed")

    async def _drain(self) -> None:
        while not self._stop.is_set():
            if not await self._claim_and_process_next():
                break

    async def _claim_and_process_next(self) -> bool:
        from igab.db.session import AsyncSessionLocal
        from igab.repositories.ai_job_repo import AIJobRepository

        async with AsyncSessionLocal() as session:
            repo = AIJobRepository(session)
            job = await repo.claim_next()
            if job is None:
                await session.rollback()
                return False
            job.status = "processing"
            job.attempts += 1
            job.started_at = datetime.now(UTC)
            session.add(job)
            await session.commit()
            job_id = job.id

        # Fresh session per job so a processing failure's rollback can never
        # undo the claim above or leak into API request sessions.
        async with AsyncSessionLocal() as session:
            repo = AIJobRepository(session)
            job = await repo.get_or_raise(job_id)
            try:
                await process_one_job(session, job)
                await session.commit()
            except Exception as exc:
                await session.rollback()
                await self._record_failure(job_id, exc)
        return True

    async def _record_failure(self, job_id: uuid.UUID, exc: Exception) -> None:
        from igab.db.session import AsyncSessionLocal
        from igab.repositories.ai_job_repo import AIJobRepository

        logger.warning("ai_worker: job %s failed: %s", job_id, exc)
        async with AsyncSessionLocal() as session:
            try:
                repo = AIJobRepository(session)
                job = await repo.get(job_id)
                if job is None:
                    return
                await record_job_failure(session, job, exc)
                await session.commit()
            except Exception:
                await session.rollback()
                logger.exception("ai_worker: could not record failure for %s", job_id)


ai_worker = AIJobWorker()


async def run_retention_cleanup(session: AsyncSession) -> list[uuid.UUID]:
    """Delete done/error job rows older than ai_activity_retention_days
    (0 = keep forever). Returns the deleted ids; the caller commits.
    Transactions and their attachments are the user's records — never
    touched here, only log rows and job-owned staging files."""
    from igab.repositories.ai_job_repo import AIJobRepository
    from igab.repositories.settings_repo import SettingsRepository
    from igab.services.settings_service import SettingsService

    raw = await SettingsService(SettingsRepository(session)).get("ai_activity_retention_days")
    try:
        days = int(raw or "30")
    except ValueError:
        days = 30
    if days <= 0:
        return []
    cutoff = datetime.now(UTC) - timedelta(days=days)
    # The heavy half of the model-call log ages out on the same setting, and
    # for the same reason. The light `ai_calls` row stays: "this call happened,
    # and it failed" is worth keeping long after the prompt is not.
    await prune_call_payloads(session, cutoff)
    return await AIJobRepository(session).delete_finished_before(cutoff)


async def prune_call_payloads(session: AsyncSession, cutoff: datetime) -> int:
    """Drop stored prompts and responses older than the cutoff."""
    from sqlalchemy import delete

    from igab.db.models import AICallPayload

    result = await session.execute(delete(AICallPayload).where(AICallPayload.created_at < cutoff))
    return int(getattr(result, "rowcount", 0) or 0)


async def cleanup_old_jobs() -> None:
    """Nightly retention pass over the AI activity log."""
    from igab.db.session import AsyncSessionLocal

    async with AsyncSessionLocal() as session:
        try:
            deleted = await run_retention_cleanup(session)
            await session.commit()
        except Exception:
            await session.rollback()
            logger.exception("ai_worker: retention cleanup failed")
            return
    for job_id in deleted:
        cleanup_staging(job_id)
    if deleted:
        logger.info("ai_worker: retention cleanup removed %d old job(s)", len(deleted))


async def sweep_orphaned_staging() -> None:
    """Daily sweep: staging dirs whose job vanished (crash between file write
    and row insert, or manual DB surgery) get removed."""
    from sqlalchemy import select

    from igab.db.models import AIJob
    from igab.db.session import AsyncSessionLocal

    root = Path(app_settings.ATTACHMENTS_DIR) / "ai_staging"
    if not root.is_dir():
        return
    dir_ids: set[str] = {p.name for p in root.iterdir() if p.is_dir()}
    if not dir_ids:
        return
    valid_ids: list[uuid.UUID] = []
    for name in dir_ids:
        try:
            valid_ids.append(uuid.UUID(name))
        except ValueError:
            continue
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(AIJob.id).where(AIJob.id.in_(valid_ids)))
        known = {str(r) for r in result.scalars().all()}
    for name in dir_ids:
        if name not in known:
            shutil.rmtree(root / name, ignore_errors=True)
