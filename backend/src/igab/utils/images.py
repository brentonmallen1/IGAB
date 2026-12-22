"""Reading a photo someone uploaded, the one way: upright, flattened, shrunk.

Receipts (`AttachmentService`) and wishlist pictures (`WishlistPictures`)
both take a phone's photo or a shop's product image and keep it as WebP. The
steps that make it keepable are the same and must stay the same — an upload
that came out sideways in one place and upright in the other is the kind of
drift this file exists to prevent.
"""

from io import BytesIO

from PIL import Image, ImageOps, UnidentifiedImageError
from pillow_heif import register_heif_opener

# iPhone cameras produce HEIC ("Keep Originals" setting); plain Pillow can't
# decode it even though the API accepts the content type.
register_heif_opener()

WEBP_QUALITY = 85
WEBP_METHOD = 6  # slowest/smallest encode — fine for one file per upload


def open_upright(content: bytes) -> Image.Image:
    """The picture in `content`, turned the way it was taken and in RGB.

    The EXIF turn must happen before any WEBP save: that save drops the
    orientation tag, so an unrotated frame becomes permanently sideways.
    Raises PIL's `UnidentifiedImageError` (an `OSError`) for bytes that are
    not a picture it can read.
    """
    img = Image.open(BytesIO(content))
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "P"):
        img = img.convert("RGB")
    return img


class UnreadablePicture(ValueError):
    """Bytes that are not a picture this server can read."""


def decoded_upright(content: bytes) -> Image.Image:
    """`open_upright`, decoded in full — the one test of "is this a picture
    we can read" for an upload. A truncated or foreign file fails here, at
    the request, rather than later where nobody sees why."""
    try:
        img = open_upright(content)
        img.load()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise UnreadablePicture(str(exc)) from exc
    return img


def fit_within(img: Image.Image, max_dimension: int) -> Image.Image:
    """Shrunk to fit a `max_dimension` square, aspect kept; never enlarged."""
    if img.width > max_dimension or img.height > max_dimension:
        img.thumbnail((max_dimension, max_dimension), Image.Resampling.LANCZOS)
    return img


def webp_bytes(img: Image.Image, quality: int = WEBP_QUALITY) -> bytes:
    out = BytesIO()
    img.save(out, "WEBP", quality=quality, method=WEBP_METHOD)
    return out.getvalue()
