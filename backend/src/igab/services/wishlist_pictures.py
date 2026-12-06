"""Where a wishlist item's picture is kept.

A file under ATTACHMENTS_DIR/wishlist, named by the item and a fresh id each
time it changes, so a picture replaced or removed leaves the old file in
place: the item's row says which file is current (`picture_path`, a field the
change log snapshots), and ⌘Z puts the old name back. The nightly attachment
sweep keeps every file a row names, and an unnamed one for its grace period
after it was let go (`tasks/attachment_sweep.py`) — which is why `retire`
touches the file rather than deleting it.

Every picture, uploaded or fetched from a shop's page, goes through the same
steps as a receipt (`utils/images.py`) and is kept as WebP, shrunk to what a
card or the item's dialog can show.
"""

import asyncio
import os
import uuid
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from igab.config import settings
from igab.domain.exceptions import InvariantViolation
from igab.utils.images import fit_within, open_upright, webp_bytes

#: Under ATTACHMENTS_DIR. Named in the attachment sweep.
PICTURE_DIR = "wishlist"
#: Big enough for the item's dialog on a large screen at 2x; a product photo
#: needs no more, and a card shows a fraction of it.
MAX_PICTURE_DIMENSION = 1200
PICTURE_MEDIA_TYPE = "image/webp"


def _encode(content: bytes) -> bytes:
    try:
        img = open_upright(content)
        img.load()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise InvariantViolation("That file is not a picture that can be read.") from exc
    return webp_bytes(fit_within(img, MAX_PICTURE_DIMENSION))


class WishlistPictures:
    def __init__(self, base_dir: Path | None = None) -> None:
        self.base_dir = base_dir or Path(settings.ATTACHMENTS_DIR)

    async def store(self, budget_id: uuid.UUID, item_id: uuid.UUID, content: bytes) -> str:
        """Keep `content` as this item's picture and return its path under
        ATTACHMENTS_DIR — the value for `picture_path`. Refused, with words
        to show, when it is not a picture."""
        encoded = await asyncio.to_thread(_encode, content)
        relative = f"{PICTURE_DIR}/{budget_id}/{item_id}/{uuid.uuid4()}.webp"
        await asyncio.to_thread(self._write, relative, encoded)
        return relative

    def _write(self, relative: str, data: bytes) -> None:
        path = self.base_dir / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def file(self, relative: str | None) -> Path | None:
        """The picture's file, when there is one and it is still on disk —
        and only inside the pictures' own folder, whatever a row says."""
        if not relative:
            return None
        root = (self.base_dir / PICTURE_DIR).resolve()
        path = (self.base_dir / relative).resolve()
        if not path.is_relative_to(root):
            return None
        return path if path.is_file() else None

    def retire(self, relative: str | None) -> None:
        """A picture the item no longer names: left on disk for ⌘Z, and
        touched, so the sweep's grace counts from now and not from when it
        was taken."""
        path = self.file(relative)
        if path is None:
            return
        try:
            os.utime(path)
        except OSError:
            pass
