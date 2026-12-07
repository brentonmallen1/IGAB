import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse

from igab.api.route import CommitRoute
from igab.api.v1.params import parse_form_client_today
from igab.api.v1.schemas.attachment import AttachmentResponse, AttachmentRotateRequest
from igab.dependencies import (
    AttachmentAccess,
    CurrentUser,
    TransactionAccess,
    get_attachment_repo,
    get_attachment_service,
    get_change_recorder,
    get_transaction_repo,
)
from igab.repositories.attachment_repo import AttachmentRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.attachment_service import AttachmentService
from igab.services.change_log import ChangeRecorder, snapshot

router = APIRouter(route_class=CommitRoute)

Recorder = Annotated[ChangeRecorder, Depends(get_change_recorder)]

ALLOWED_CONTENT_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
    "image/gif",
    "application/pdf",
}
#: The upload ceiling. One number, two derived forms — the megabyte figure was
#: typed into the refusal message beside it and into four places on the client,
#: and a limit spelled that often eventually disagrees with the check that
#: enforces it. The client keeps its own copy (it has to pre-check before
#: sending) and `tests/unit/test_upload_limit_agreement.py` asserts the two
#: still agree.
MAX_FILE_MB = 20
MAX_FILE_SIZE = MAX_FILE_MB * 1024 * 1024
TOO_LARGE_DETAIL = f"File too large (max {MAX_FILE_MB}MB)"


async def read_upload(file: UploadFile) -> bytes:
    """An uploaded file's bytes, refused over `MAX_FILE_SIZE` — read no
    further than one byte past the limit, so an oversized upload is never
    held whole in memory just to be measured. The one read for every upload
    under this ceiling: a receipt, an attachment, a wish's picture."""
    content = await file.read(MAX_FILE_SIZE + 1)
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=TOO_LARGE_DETAIL)
    return content


@router.get("/transactions/{transaction_id}/attachments", response_model=list[AttachmentResponse])
async def list_attachments(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
) -> list[AttachmentResponse]:
    attachments = await attachment_repo.get_for_transaction(transaction_id)
    return [AttachmentResponse.model_validate(a, from_attributes=True) for a in attachments]


@router.post(
    "/transactions/{transaction_id}/attachments",
    response_model=AttachmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_attachment(
    transaction_id: TransactionAccess,
    current_user: CurrentUser,
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    attachment_service: Annotated[AttachmentService, Depends(get_attachment_service)],
    recorder: Recorder,
    file: UploadFile = File(...),
    client_today: str | None = Form(None),
) -> AttachmentResponse:
    txn = await txn_repo.get(transaction_id)
    if txn is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found")

    if file.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File type {file.content_type} not allowed",
        )

    content = await read_upload(file)

    try:
        attachment = await attachment_service.upload(
            txn=txn,
            file_content=content,
            original_filename=file.filename or "attachment",
            content_type=file.content_type or "image/jpeg",
            client_today=parse_form_client_today(client_today),
        )
    except ValueError as e:
        # Corrupt/unreadable PDF or image
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unreadable file: {e}"
        ) from e
    await recorder.record(
        budget_id=txn.budget_id,
        entity_type="attachment",
        entity_id=attachment.id,
        action="create",
        after=snapshot("attachment", attachment),
    )
    return AttachmentResponse.model_validate(attachment, from_attributes=True)


@router.get("/attachments/{attachment_id}")
async def get_attachment(
    attachment_id: AttachmentAccess,
    current_user: CurrentUser,
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
    attachment_service: Annotated[AttachmentService, Depends(get_attachment_service)],
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    thumbnail: bool = False,
) -> FileResponse:
    attachment = await attachment_repo.get_by_id(attachment_id)
    if attachment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    txn = await txn_repo.get(attachment.transaction_id)
    if txn is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found")

    if thumbnail:
        file_path = attachment_service.get_thumbnail_path(attachment, txn)
    else:
        file_path = attachment_service.get_file_path(attachment, txn)

    if not file_path.exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="File not found on disk")

    # Thumbnails are always WebP renders — for PDFs the full file and its
    # thumbnail have different types.
    return FileResponse(
        path=file_path,
        media_type="image/webp" if thumbnail else attachment.content_type,
        # The stored bytes are a WebP re-encode; serving them under the
        # original .jpg/.HEIC name broke anything that trusts the extension.
        filename=_download_name(attachment.original_filename, attachment.content_type),
    )


def _download_name(original_filename: str, content_type: str) -> str:
    """Original name with the extension corrected to the STORED format."""
    ext = {"image/webp": ".webp", "application/pdf": ".pdf"}.get(content_type)
    if not ext:
        return original_filename
    stem = original_filename.rsplit(".", 1)[0] if "." in original_filename else original_filename
    return f"{stem}{ext}"


@router.post("/attachments/{attachment_id}/rotate", response_model=AttachmentResponse)
async def rotate_attachment(
    attachment_id: AttachmentAccess,
    body: AttachmentRotateRequest,
    current_user: CurrentUser,
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
    attachment_service: Annotated[AttachmentService, Depends(get_attachment_service)],
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    recorder: Recorder,
) -> AttachmentResponse:
    """Rotate an image attachment clockwise; the change is persisted on disk."""
    attachment = await attachment_repo.get_by_id(attachment_id)
    if attachment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    txn = await txn_repo.get(attachment.transaction_id)
    if txn is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found")

    try:
        updated = await attachment_service.rotate(attachment, txn, body.degrees)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
    except FileNotFoundError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File not found on disk"
        ) from e
    # `_degrees` is the whole record: a rotate's inverse is the complementary
    # rotation (transpose is lossless), not a field restore.
    await recorder.record(
        budget_id=txn.budget_id,
        entity_type="attachment",
        entity_id=attachment.id,
        action="update",
        before={"_degrees": body.degrees},
        after={"_degrees": body.degrees},
    )
    return AttachmentResponse.model_validate(updated, from_attributes=True)


@router.delete("/attachments/{attachment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_attachment(
    attachment_id: AttachmentAccess,
    current_user: CurrentUser,
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
    attachment_service: Annotated[AttachmentService, Depends(get_attachment_service)],
    txn_repo: Annotated[TransactionRepository, Depends(get_transaction_repo)],
    recorder: Recorder,
) -> None:
    attachment = await attachment_repo.get_by_id(attachment_id)
    if attachment is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found")

    txn = await txn_repo.get(attachment.transaction_id)
    if txn is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaction not found")

    await recorder.record(
        budget_id=txn.budget_id,
        entity_type="attachment",
        entity_id=attachment.id,
        action="delete",
        before=snapshot("attachment", attachment),
    )
    await attachment_service.delete(attachment, txn)


@router.post("/transactions/attachments/check", response_model=dict[str, bool])
async def check_attachments(
    transaction_ids: list[uuid.UUID],
    current_user: CurrentUser,
    attachment_repo: Annotated[AttachmentRepository, Depends(get_attachment_repo)],
) -> dict[str, bool]:
    has_attachments = await attachment_repo.has_attachments(transaction_ids, current_user.id)
    return {str(tid): tid in has_attachments for tid in transaction_ids}
