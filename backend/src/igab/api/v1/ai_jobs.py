import uuid
from collections.abc import Sequence
from datetime import UTC, date, datetime
from hashlib import sha256
from pathlib import Path, PurePosixPath
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status

from igab.api.route import CommitRoute
from igab.api.v1.attachments import ALLOWED_CONTENT_TYPES, read_upload
from igab.api.v1.params import parse_form_client_today
from igab.api.v1.schemas.ai_job import (
    ActiveCountResponse,
    AIJobListResponse,
    AIJobResponse,
    DescriptionRequest,
)
from igab.api.v1.schemas.base import ApiModel
from igab.config import settings as app_settings
from igab.db.models import AIJob, Transaction
from igab.dependencies import (
    BudgetAccess,
    CurrentUser,
    SessionDep,
    get_account_repo,
    get_ai_job_repo,
    get_attachment_repo,
    get_settings_service,
    get_transaction_repo,
)
from igab.domain.exceptions import InvariantViolation
from igab.domain.receipt_crosscheck import MAX_VIEWS
from igab.repositories.account_repo import AccountRepository
from igab.repositories.ai_job_repo import AIJobRepository
from igab.repositories.attachment_repo import AttachmentRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.ai_draft_service import parse_extraction
from igab.services.receipt_placement import UNPLACED, bank_match
from igab.services.settings_service import SettingsService
from igab.tasks.ai_worker import (
    FINISHED_STATUSES,
    PDF,
    VIEWS_ADDED_BY,
    ai_worker,
    cleanup_staging,
    finish_placement,
    staged_images,
    staged_views,
    staging_dir,
    views_left,
)
from igab.utils.clock import recorded_on
from igab.utils.images import UnreadablePicture, decoded_upright
from igab.utils.pdf import is_pdf

router = APIRouter(route_class=CommitRoute)


async def _get_owned_job(repo: AIJobRepository, job_id: uuid.UUID, budget_id: uuid.UUID) -> AIJob:
    # `get_with_review` rather than `get`: every caller here either serialises
    # the job or mutates and then serialises it, and `AIJobResponse` requires
    # `needs_review`.
    job = await repo.get_with_review(job_id)
    if job is None or str(job.budget_id) != str(budget_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AI job not found")
    return job


async def _reloaded(repo: AIJobRepository, job: AIJob) -> AIJob:
    """Re-read a just-committed job so its computed field is current.

    Submit, retry and reprocess all write and then serialise. The commit
    expires the instance, and `needs_review` is not a column that comes back
    with it — it has to be asked for again.
    """
    reloaded = await repo.get_with_review(job.id)
    if reloaded is None:  # pragma: no cover - the row was just committed
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="AI job not found")
    return reloaded


async def _bank_matches(session, jobs: list[AIJob]) -> dict[uuid.UUID, Transaction]:
    """For each receipt still waiting for an account, the one row in the
    budget it could be the paper for — asked now, because the bank's row
    usually arrives after the photo."""
    from decimal import Decimal

    out: dict[uuid.UUID, Transaction] = {}
    for job in jobs:
        draft = (job.result or {}).get("draft") if job.status == UNPLACED else None
        if not draft or not draft.get("amount") or not draft.get("date"):
            continue
        match = await bank_match(
            session, job.budget_id, Decimal(draft["amount"]), date.fromisoformat(draft["date"])
        )
        if match is not None:
            out[job.id] = match
    return out


async def _respond(session, jobs: list[AIJob]) -> list[AIJobResponse]:
    """Serialise jobs with everything that is asked at read time."""
    matches = await _bank_matches(session, jobs)
    return [AIJobResponse.from_job(j, bank_match=matches.get(j.id)) for j in jobs]


def _safe_filename(name: str | None) -> str:
    """Reduce an uploaded filename to a bare basename that cannot escape a directory.

    Starlette hands back the Content-Disposition filename verbatim, so this is
    attacker-controlled, and joining it onto a Path is what makes that dangerous:
    `Path(base) / "../../x"` walks out of the staging directory, and worse, an
    absolute component discards `base` entirely — `Path("/a/b") / "/etc/cron.d/x"`
    is just `/etc/cron.d/x`. Either one turns a receipt upload into an arbitrary
    file write.

    PurePosixPath().name keeps the last component and drops any directory part;
    backslashes are folded too, since they are not separators on POSIX and would
    otherwise survive into the stored name. "..", "/" and "" all reduce to
    nothing, hence the fallback.
    """
    candidate = PurePosixPath(name or "").name.replace("\\", "_").strip()
    # PurePosixPath("..").name is ".." rather than "", and `stage_dir / ".."`
    # is the parent directory — a failed write rather than an escaped one, but
    # not something to hand to the filesystem either.
    if candidate in {"", ".", ".."}:
        return "receipt.jpg"
    return candidate


async def _receipt_photos(
    files: list[UploadFile],
    attachment_repo: AttachmentRepository,
    budget_id: uuid.UUID,
    *,
    room: int = MAX_VIEWS,
    held: Sequence[str] = (),
) -> list[tuple[str, str, bytes]]:
    """The uploaded photos of one receipt, checked: (filename, type, bytes).

    `room`: how many more the scan takes (`views_left`); `held`: the
    sha256 of the source bytes of the photos it already has, for adding
    views to it. Refused: more than `room`, a type that is not an image or a
    PDF, a PDF beside anything else (a PDF is the whole document, read on
    its own), a picture that cannot be read, and a photo already in the
    budget or already on this scan — the same receipt twice would
    double-count the expense."""
    if not files or len(files) > room:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"A receipt is read from 1 to {MAX_VIEWS} photos",
        )
    for file in files:
        if file.content_type not in ALLOWED_CONTENT_TYPES:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"File type {file.content_type} not allowed",
            )
    if (held or len(files) > 1) and any(f.content_type == PDF for f in files):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="A PDF is read on its own — add photos to a photo receipt",
        )
    photos: list[tuple[str, str, bytes]] = []
    seen = set(held)
    for file in files:
        content = await read_upload(file)
        if file.content_type != PDF and not is_pdf(content):
            try:
                decoded_upright(content)
            except UnreadablePicture as exc:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unreadable file: {exc}"
                ) from exc
        digest = sha256(content).hexdigest()
        # Refusing here loses nothing: the image is demonstrably already in
        # the budget, and the response carries the transaction so the client
        # can offer to open it.
        duplicate = await attachment_repo.find_duplicate_in_budget(budget_id, digest)
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "message": "You've already added this receipt",
                    "transaction_id": str(duplicate.transaction_id),
                },
            )
        if digest in seen:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={"message": "That photo is already on this receipt"},
            )
        seen.add(digest)
        photos.append((_safe_filename(file.filename), file.content_type or "image/jpeg", content))
    return photos


def _stage(job_id: uuid.UUID, photos: list[tuple[str, str, bytes]]) -> list[str]:
    """Write the photos to the job's staging directory; their paths relative
    to ATTACHMENTS_DIR. Each in its own directory: two phone photos are
    often both named image.jpg."""
    paths: list[str] = []
    for name, _, content in photos:
        folder = staging_dir(job_id) / uuid.uuid4().hex[:8]
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(content)
        paths.append(f"ai_staging/{job_id}/{folder.name}/{name}")
    return paths


@router.post(
    "/{budget_id}/ai/receipts",
    response_model=AIJobResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_receipt(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
    settings_svc: Annotated[SettingsService, Depends(get_settings_service)],
    files: list[UploadFile] | None = File(None),
    # The one-photo field from before a receipt took several, kept for
    # bundles cached across the deploy (an installed PWA runs its old copy).
    file: UploadFile | None = File(None),
    # Optional: a receipt scanned with no account waits, unplaced, until
    # the card on it or a person says where it goes (receipt_placement).
    account_id: uuid.UUID | None = Form(None),
    client_today: str | None = Form(None),
) -> AIJobResponse:
    """Queue one receipt for AI extraction, from one photo or several views
    of it (`MAX_VIEWS`). Returns immediately; the worker creates one
    needs-review transaction with every photo attached.

    Deliberately does NOT check whether the model can do vision. This used to
    reject the upload with a 422 before anything was persisted, which
    destroyed the photo — the user had nothing to retry and no record it ever
    happened. Every model/availability problem now belongs to the worker,
    which already degrades correctly: a terminal failure still produces a $0
    needs-review transaction with the image attached (_create_failure_stub),
    so a receipt is never stranded. Only malformed requests are rejected here.
    """
    await _check_submittable(settings_svc, account_repo, budget_id, account_id)
    photos = await _receipt_photos(
        (files or []) + ([file] if file is not None else []), attachment_repo, budget_id
    )

    today = parse_form_client_today(client_today)
    job_id = uuid.uuid4()
    first_name, first_type, _ = photos[0]
    job = await job_repo.create(
        id=job_id,
        budget_id=budget_id,
        kind="receipt",
        status="queued",
        payload={
            **({"account_id": str(account_id)} if account_id is not None else {}),
            "original_filename": first_name,
            "content_type": first_type,
            "staged_paths": _stage(job_id, photos),
            "client_today": today.isoformat(),
        },
    )
    # Commit before waking the worker — it reads from its own session and
    # must see the row. `CommitRoute` commits too, but only once this handler
    # returns, and `notify()` happens inside it. This one stays.
    #
    # It was also the first sighting of the wider defect: the original comment
    # here read "get_session would otherwise commit after we return", which is
    # true of every mutating route in the app, not just this one. See
    # `igab.api.route`.
    await session.commit()
    ai_worker.notify()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


@router.post(
    "/{budget_id}/ai/descriptions",
    response_model=AIJobResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_description(
    budget_id: BudgetAccess,
    body: DescriptionRequest,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
    account_repo: Annotated[AccountRepository, Depends(get_account_repo)],
    settings_svc: Annotated[SettingsService, Depends(get_settings_service)],
) -> AIJobResponse:
    """Queue a typed or dictated description for the model. Returns at once,
    like a receipt: nobody waits on the model at a checkout, and the row
    arrives for review — or, with no account, waits in AI Activity until a
    person chooses one. The words are kept on the job either way."""
    text = body.text.strip()
    if not text:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="text is required"
        )
    await _check_submittable(settings_svc, account_repo, budget_id, body.account_id)
    today = parse_form_client_today(body.client_today)
    job = await job_repo.create(
        budget_id=budget_id,
        kind="nl_parse",
        status="queued",
        payload={
            **({"account_id": str(body.account_id)} if body.account_id is not None else {}),
            "text": text,
            "client_today": today.isoformat(),
        },
    )
    # Committed before the worker is woken, for the reason submit_receipt gives.
    await session.commit()
    ai_worker.notify()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


async def _check_submittable(
    settings_svc: SettingsService,
    account_repo: AccountRepository,
    budget_id: uuid.UUID,
    account_id: uuid.UUID | None,
) -> None:
    """What every queued entry must pass before it is accepted: a model host
    to eventually read it, and an account (if one is named) in this budget.
    Everything else — the model being up, able to read it — is the worker's."""
    if not await settings_svc.get("ollama_host"):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Ollama is not configured — set a host in System → AI",
        )
    if account_id is not None:
        account = await account_repo.get(account_id)
        if account is None or str(account.budget_id) != str(budget_id):
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")


@router.get("/{budget_id}/ai/jobs", response_model=AIJobListResponse)
async def list_jobs(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
    status_filter: str | None = None,
    kind: str | None = None,
    transaction_id: uuid.UUID | None = None,
    needs_review: bool | None = None,
    limit: int = 50,
    offset: int = 0,
) -> AIJobListResponse:
    """The AI log. `needs_review` splits it into the page's two sections —
    true for the work waiting on the user, false for everything else — so
    "Needs your approval" is complete rather than whatever landed on the
    current page of History."""
    jobs, total = await job_repo.list_for_budget(
        budget_id,
        status=status_filter,
        kind=kind,
        transaction_id=transaction_id,
        needs_review=needs_review,
        limit=min(limit, 200),
        offset=offset,
    )
    return AIJobListResponse(jobs=await _respond(session, jobs), total_count=total)


@router.get("/{budget_id}/ai/jobs/active-count", response_model=ActiveCountResponse)
async def active_job_count(
    budget_id: BudgetAccess,
    current_user: CurrentUser,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
) -> ActiveCountResponse:
    """Badge counts: work in flight, and work waiting for the user — rows to
    approve, and receipts waiting for an account. The page files both under
    "needs you" (`NEEDS_REVIEW_EXPR`), so the badge counts both."""
    return ActiveCountResponse(
        count=await job_repo.active_count(budget_id),
        needs_review=await txn_repo.count_ai_needs_review(budget_id)
        + await job_repo.unplaced_count(budget_id),
    )


@router.get("/{budget_id}/ai/jobs/{job_id}", response_model=AIJobResponse)
async def get_job(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
) -> AIJobResponse:
    job = await _get_owned_job(job_repo, job_id, budget_id)
    [response] = await _respond(session, [job])
    return response


@router.post("/{budget_id}/ai/jobs/{job_id}/retry", response_model=AIJobResponse)
async def retry_job(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
) -> AIJobResponse:
    job = await _get_owned_job(job_repo, job_id, budget_id)
    if job.status != "error":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only failed jobs can be retried",
        )
    job.status = "queued"
    job.attempts = 0
    job.error = None
    job.finished_at = None
    job.available_at = datetime.now(UTC)
    session.add(job)
    await session.commit()
    ai_worker.notify()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


@router.post("/{budget_id}/ai/jobs/{job_id}/reprocess", response_model=AIJobResponse)
async def reprocess_job(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
) -> AIJobResponse:
    """Re-queue a completed job to run again with the current model settings.
    Useful after changing models or for getting better results on a failed extraction.
    A receipt is read again from every photo it has."""
    job = await _get_owned_job(job_repo, job_id, budget_id)
    _requeue(job)
    session.add(job)
    await session.commit()
    ai_worker.notify()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


def _check_finished(job: AIJob) -> None:
    if job.status not in FINISHED_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only completed jobs can be reprocessed",
        )


def _requeue(job: AIJob) -> None:
    """Send a finished job back to be read again from scratch."""
    _check_finished(job)
    job.status = "queued"
    job.attempts = 0
    job.error = None
    job.result = None
    job.model = None  # Will be set when the new model processes it
    job.started_at = None
    job.finished_at = None
    job.available_at = datetime.now(UTC)


@router.post("/{budget_id}/ai/jobs/{job_id}/views", response_model=AIJobResponse)
async def add_receipt_views(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
    files: list[UploadFile] = File(...),
) -> AIJobResponse:
    """Add more photos of a scanned receipt and read it again from all of
    them — the same receipt, a second look, never a second transaction.

    The photos are staged like the ones taken at submit, and stored on the
    receipt's row once read (`finish_placement`), turned the way they were
    read; a failed read still stores them on a row that has one
    (`_create_failure_stub`). Then it is re-queued like `/reprocess`.
    Accepted up to `views_left`, the number the review offers by."""
    job = await _get_owned_job(job_repo, job_id, budget_id)
    room = views_left(job)
    if room == 0:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="This receipt takes no more photos",
        )
    # Known by the hash of the bytes that came in: a stored copy is a WebP
    # re-encode, which no upload ever matches.
    stored = [await attachment_repo.get_by_id(aid) for aid in job.attachment_ids]
    held = [a.content_hash for a in stored if a is not None and a.content_hash]
    staged = staged_images(job)
    held += [sha256(path.read_bytes()).hexdigest() for path in staged]
    photos = await _receipt_photos(files, attachment_repo, budget_id, room=room, held=held)
    _requeue(job)
    root = Path(app_settings.ATTACHMENTS_DIR)
    job.payload = {
        **(job.payload or {}),
        "staged_paths": [str(p.relative_to(root)) for p in staged] + _stage(job.id, photos),
        # On a live row, storing them is this person's act (⌘Z takes it back).
        **({VIEWS_ADDED_BY: str(current_user.id)} if job.transaction_account_id else {}),
    }
    session.add(job)
    await session.commit()
    ai_worker.notify()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


class PlaceReceiptBody(ApiModel):
    """Exactly one: the account to put the receipt in, or the existing row
    (the bank's own) to put it on."""

    account_id: uuid.UUID | None = None
    transaction_id: uuid.UUID | None = None


@router.post("/{budget_id}/ai/jobs/{job_id}/place", response_model=AIJobResponse)
async def place_receipt(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    body: PlaceReceiptBody,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
) -> AIJobResponse:
    """Give a waiting receipt or description its account, or its bank row.

    The stored extraction is read again against today's categories, so a
    category added while the receipt waited is one it can land in. A receipt
    whose extraction failed becomes the same $0 stub a failure with an
    account always became. What this creates or edits records through
    TransactionService, so ⌘Z takes it back like any other entry."""
    from igab.services.receipt_placement import attach_to, create_in, open_account
    from igab.tasks.ai_worker import _build_services

    if (body.account_id is None) == (body.transaction_id is None):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose an account or a transaction, not both",
        )
    job = await _get_owned_job(job_repo, job_id, budget_id)
    if job.status != UNPLACED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="This entry already has an account"
        )
    payload = job.payload or {}
    # A receipt is placed with its photos; a description has none to lose.
    staged = staged_views(job)
    if not staged and job.kind == "receipt":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="The receipt image is no longer stored"
        )

    svcs = _build_services(session)
    # A person placing it: their undo stack, as with any entry they make
    # (the worker's own writes carry no actor — see get_transaction_service).
    svcs["transactions"].changes.actor_user_id = current_user.id
    draft = None
    extraction = (job.result or {}).get("extraction")
    if isinstance(extraction, dict):
        categories = await svcs["transactions"].category_repo.get_fileable_with_group_names(
            budget_id
        )
        today = (
            date.fromisoformat(payload["client_today"])
            if payload.get("client_today")
            else recorded_on(None, None)
        )
        try:
            draft = parse_extraction(
                extraction,
                kind=job.kind,
                client_today=today,
                category_names=[(cat.name, group) for cat, group in categories],
            )
        except InvariantViolation:
            draft = None  # an unusable extraction places like a failed one

    if body.transaction_id is not None:
        txn = await svcs["transactions"].transaction_repo.get(body.transaction_id)
        if txn is None or txn.budget_id != budget_id or txn.parent_transaction_id is not None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found"
            )
        await attach_to(svcs, job, txn, draft)
    else:
        account = await open_account(session, budget_id, body.account_id)
        if account is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Account not found")
        txn = await create_in(svcs, job, account.id, draft)

    await finish_placement(svcs, job, txn, staged)
    job.status = "error" if job.error else "done"
    job.result = {**(job.result or {}), "placed_by": "person"}
    session.add(job)
    await session.commit()
    return AIJobResponse.from_job(await _reloaded(job_repo, job))


# The job lifecycle (retry, reprocess, delete) is deliberately absent from
# the change log (see change_log.py's exclusion list): job rows are worker
# state whose fields the worker overwrites at will — undoing a retry would
# fight the queue, not restore budget data. What a job DID to the budget —
# the transaction it created — records through TransactionService as
# source="ai" and undoes like any other row.
@router.delete("/{budget_id}/ai/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_job(
    budget_id: BudgetAccess,
    job_id: uuid.UUID,
    current_user: CurrentUser,
    session: SessionDep,
    job_repo: Annotated[AIJobRepository, Depends(get_ai_job_repo)],
) -> None:
    """Remove a job from the log (and its staged file). Never touches the
    transaction it may have created."""
    job = await _get_owned_job(job_repo, job_id, budget_id)
    if job.status == "processing":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete a job while it is processing",
        )
    await session.delete(job)
    await session.flush()
    cleanup_staging(job_id)
