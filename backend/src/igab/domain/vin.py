"""A vehicle identification number, as a person types it.

Seventeen letters and digits; I, O and Q are never used (they read as 1
and 0). The check digit in position 9 is a North American rule only, so it
is not enforced: CarAPI decodes, and says when it cannot.
"""

import re

_VIN = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")
#: Spaces and dashes people copy from a title or a windshield label.
_SEPARATORS = re.compile(r"[\s-]+")

VIN_PROBLEM = "A VIN is 17 letters and digits, without I, O or Q."


def normalize_vin(raw: str) -> str | None:
    """The VIN in capitals with separators removed, or None when it cannot
    be one."""
    vin = _SEPARATORS.sub("", raw).upper()
    return vin if _VIN.match(vin) else None
