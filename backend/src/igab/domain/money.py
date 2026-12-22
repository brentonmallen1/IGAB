"""Money parsing and validation shared by API schemas and importers.

Postgres `Numeric` happily stores NaN — and a single NaN poisons every SUM
the app runs, silently breaking all balances. Every user-supplied amount goes
through `Money` (API) or `parse_csv_amount` (imports) so non-finite values,
absurd magnitudes, and sub-cent noise are rejected at the boundary.
"""

import re
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Annotated

from pydantic import AfterValidator

MAX_ABS_AMOUNT = Decimal("9999999999999")  # 10^13 — beyond any household ledger
MAX_DECIMAL_PLACES = 4  # matches the Numeric(19, 4) columns


def validate_money(value: Decimal) -> Decimal:
    if not value.is_finite():
        raise ValueError("amount must be a finite number")
    exponent = value.as_tuple().exponent
    if isinstance(exponent, int) and exponent < -MAX_DECIMAL_PLACES:
        raise ValueError(f"amount supports at most {MAX_DECIMAL_PLACES} decimal places")
    if abs(value) > MAX_ABS_AMOUNT:
        raise ValueError("amount is out of range")
    return value


Money = Annotated[Decimal, AfterValidator(validate_money)]

_CURRENCY_CHARS = re.compile(r"[$€£¥\s]")


def parse_csv_amount(raw: str) -> Decimal:
    """Parse a CSV amount string exactly — never through float.

    Handles currency symbols, parentheses negatives, and thousands
    separators. Separator rules:
    - Both "." and "," present → the rightmost one is the decimal point.
    - Only "," present: comma groups of exactly three digits are thousands
      ("1,234" → 1234); a comma followed by 1–2 digits is an ambiguous
      European decimal and is REJECTED rather than silently corrupted.
    - Only "." present → decimal point.
    """
    cleaned = _CURRENCY_CHARS.sub("", raw.strip())
    if not cleaned:
        raise ValueError("empty amount")

    negative = False
    if cleaned.startswith("(") and cleaned.endswith(")"):
        negative = True
        cleaned = cleaned[1:-1]
    if cleaned.startswith("-"):
        negative = True
        cleaned = cleaned[1:]
    elif cleaned.startswith("+"):
        cleaned = cleaned[1:]

    has_dot = "." in cleaned
    has_comma = "," in cleaned

    if has_dot and has_comma:
        # Rightmost separator is the decimal point; strip the other entirely.
        if cleaned.rfind(".") > cleaned.rfind(","):
            cleaned = cleaned.replace(",", "")
        else:
            cleaned = cleaned.replace(".", "").replace(",", ".")
    elif has_comma:
        parts = cleaned.split(",")
        if all(len(p) == 3 for p in parts[1:]) and parts[0] and len(parts[0]) <= 3:
            cleaned = cleaned.replace(",", "")  # 1,234 / 12,345,678 → thousands
        else:
            raise ValueError(
                f"ambiguous amount '{raw.strip()}': use a dot as the decimal separator"
            )

    try:
        value = Decimal(cleaned)
    except InvalidOperation as e:
        raise ValueError(f"cannot parse amount '{raw.strip()}'") from e

    return validate_money(-value if negative else value)


CENT = Decimal("0.01")

#: A purchase under this is a small one on the Dispensable report: the coffee,
#: the snack, the app — the buys that are forgotten one at a time and add up.
#: Strictly under, as the page says it: a $20.00 purchase is not small. Served
#: (`small_purchase_limit`) so the page names the figure and never repeats it.
SMALL_PURCHASE_LIMIT = Decimal("20")


def quantize_cents(amount: Decimal) -> Decimal:
    """Round to whole cents, banker's rounding.

    Twenty-three call sites wrote `quantize(Decimal("0.01"))` with no rounding
    argument, which takes the mode from the *global decimal context*. That is
    the same answer this gives — ROUND_HALF_EVEN is the default — but it is the
    right answer by accident: any code that set `getcontext().rounding` would
    silently change how money rounds across every report in the app, with
    nothing naming the convention to notice it had moved.

    Half-even rather than half-up because it is unbiased over many roundings:
    half-up drags a long column of figures upward, and these are summed.

    The exceptions are deliberate and named where they occur —
    `distribute_cover` rounds DOWN so a proposal can never exceed Ready to
    Assign, and `model_cents` rounds a model's own figures half-up before
    `ai_draft_service` repairs them to sum exactly.
    """
    return amount.quantize(CENT, rounding=ROUND_HALF_EVEN)


def model_cents(value: object) -> Decimal | None:
    """A figure an AI model wrote, in whole cents — None when it is no
    number at all (null, a bool, text, NaN, infinity).

    Half-up, unlike `quantize_cents`: a model writes 5.499 or 0.1 + 0.2 for
    a printed price, one figure at a time, so the unbiased-sum argument does
    not apply and the reading a person would make of the receipt does."""
    if value is None or isinstance(value, bool):  # bool is an int subclass
        return None
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    # A quiet NaN quantizes to NaN without raising, and one NaN poisons
    # every sum it reaches (module docstring).
    if not number.is_finite():
        return None
    return number.quantize(CENT, rounding=ROUND_HALF_UP)


def format_csv_amount(amount: Decimal) -> str:
    """Money as a CSV cell, and the exact inverse of :func:`parse_csv_amount`.

    Beside its reader on purpose. An f-string at a call site is how the two
    directions drift — one of them gains thousands separators, or a currency
    symbol, or four decimal places, and the file stops reading back. The
    round-trip is pinned by a test rather than by matching format strings by
    eye.

    Plain, a leading minus for negatives, no separators: the subset every
    spreadsheet and every reader here agrees on. Two decimals for whole cents,
    which is nearly every amount — and the stored value, up to
    `MAX_DECIMAL_PLACES`, for one that is not. Amounts are stored to four
    places, and rounding those to cents made the export lossy: -12.345 wrote
    -12.34, the column stopped summing to the balance, and reading the file
    back gave a different ledger. The reader never needed the rounding;
    `parse_csv_amount("-12.345")` is exact.
    """
    cents = quantize_cents(amount)
    if cents == amount:
        return f"{cents:.2f}"
    stored = amount.quantize(Decimal(1).scaleb(-MAX_DECIMAL_PLACES), rounding=ROUND_HALF_EVEN)
    return f"{stored.normalize():f}"
