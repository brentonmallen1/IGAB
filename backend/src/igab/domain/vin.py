"""A vehicle identification number, as a person types it.

Seventeen letters and digits; I, O and Q are never used (they read as 1
and 0). Case, spaces and dashes are forgiven: the VIN is read in capitals
with its separators removed, which is the form CarAPI is sent.

The 9th character is a check digit over the other sixteen (49 CFR 565.15),
so a single mistyped character is caught here rather than spent as a
decode credit. It is a North American rule, and enforcing it is right
because CarAPI is asked for US values only (`integrations/carapi`).
"""

import re

_VIN = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")
#: Spaces and dashes people copy from a title or a windshield label.
_SEPARATORS = re.compile(r"[\s-]+")

#: Each letter's value in the check-digit sum.
_LETTER_VALUES = dict(
    zip(
        "ABCDEFGHJKLMNPRSTUVWXYZ",
        (1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 7, 9, 2, 3, 4, 5, 6, 7, 8, 9),
        strict=True,
    )
)
#: Each position's weight; the check digit's own position weighs nothing.
_WEIGHTS = (8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2)

VIN_PROBLEM = "A VIN is 17 letters and digits, without I, O or Q."
VIN_MISTYPED = (
    "That VIN's check digit (its 9th character) doesn't match the rest, "
    "so one character is probably mistyped."
)


def normalize_vin(raw: str) -> str | None:
    """The VIN in capitals with separators removed, or None when it cannot
    be one."""
    vin = _SEPARATORS.sub("", raw).upper()
    return vin if _VIN.match(vin) else None


def check_digit(vin: str) -> str:
    """The 9th character a well-formed (`normalize_vin`) VIN must carry."""
    total = sum(
        (int(c) if c.isdigit() else _LETTER_VALUES[c]) * w
        for c, w in zip(vin, _WEIGHTS, strict=True)
    )
    remainder = total % 11
    return "X" if remainder == 10 else str(remainder)


class VinRefused(ValueError):
    """What was typed cannot be sent as a VIN; the message says why."""


def read_vin(raw: str) -> str:
    """The VIN to send CarAPI, or `VinRefused` before any request is made."""
    vin = normalize_vin(raw)
    if vin is None:
        raise VinRefused(VIN_PROBLEM)
    if vin[8] != check_digit(vin):
        raise VinRefused(VIN_MISTYPED)
    return vin
