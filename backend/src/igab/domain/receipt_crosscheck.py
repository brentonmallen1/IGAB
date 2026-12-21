"""Several photos of one receipt, read against each other — pure.

A person who takes a second photo of a receipt is giving the model a second
look at the same paper, not a second purchase. Each photo is read on its
own, with the same single-image read as always (the prompt is not changed:
a prompt edit slowed thinking reads before, see the receipt-runaway notes),
and this module decides what the receipt says from those reads.

Per field (total, date, payee, card ending):

- Every view that read it agrees: the field is *agreed*.
- A view that did not read it takes the value of one that did.
- Views disagree: the value of the view whose line items add up to its own
  total wins (a read that checks out on paper was read carefully), else the
  value most views read, else the first view's. The field is recorded as
  *differed*, with every view's value, so the review can name them.

The line items, split, category and memo come from one view — the one
whose total was chosen. Stitching the parts of a long receipt together is
out of scope: every view is assumed to show the whole receipt.

There is no tax field to compare: the reply schema has none, and a tax line
is not read on its own (`receipt_checks.LINE_ITEM_TAX_TOLERANCE`).
"""

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

#: The most photos one receipt is read from. Each view is a full read, so
#: the wait grows with every one; past four nothing more is learned.
MAX_VIEWS = 4

#: The fields compared across views, in the order the review names them.
FIELDS = ("total", "date", "payee", "card_last4")


@dataclass(frozen=True)
class ViewRead:
    """What one photo said, in the terms views are compared on."""

    #: The amount the read gives, signed as the draft's.
    total: Decimal
    #: The date read off the receipt, when one was read and is plausible.
    #: None: no date printed, or one misread outside the window.
    date: date | None
    payee: str | None
    card_last4: str | None
    #: The read was itemized and its line items add up to its own total.
    items_add_up: bool


@dataclass(frozen=True)
class Crosscheck:
    """What the views decided."""

    #: The view whose line items, split and category the draft keeps.
    chosen: int
    #: The value of each field, None when no view read it.
    values: dict[str, object]
    #: Fields two or more views read, all alike.
    agreed: tuple[str, ...] = ()
    #: Fields the views read differently: every view's value, None where a
    #: view did not read it.
    differed: dict[str, tuple[object, ...]] = field(default_factory=dict)
    #: How many views were compared.
    views: int = 1

    @property
    def confirmed(self) -> bool:
        """Two or more photos agree on what matters most: the amount and the day."""
        return "total" in self.agreed and "date" in self.agreed

    def as_json(self) -> dict:
        return {
            "views": self.views,
            "agreed": list(self.agreed),
            "differed": {
                name: [_json_value(v) for v in values] for name, values in self.differed.items()
            },
            "chosen": {name: _json_value(self.values[name]) for name in self.differed},
            "confirmed": self.confirmed,
        }


def _json_value(value: object) -> object:
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, date):
        return value.isoformat()
    return value


def _key(name: str, value: object) -> object:
    """What two reads of a field must share to agree. A payee is the same
    store however the model cased or spaced it; everything else is exact —
    a total a cent apart is a different total."""
    if name == "payee" and isinstance(value, str):
        return " ".join(value.casefold().split())
    return value


def _pick(name: str, reads: Sequence[ViewRead]) -> tuple[int | None, bool, bool]:
    """Which view's value of `name` stands: (index, agreed, differed)."""
    present = [(i, getattr(r, name)) for i, r in enumerate(reads) if getattr(r, name) is not None]
    if not present:
        return None, False, False
    keys = [_key(name, v) for _, v in present]
    if len(set(keys)) == 1:
        return present[0][0], len(present) > 1, False
    trusted = [(i, k) for (i, _), k in zip(present, keys, strict=True) if reads[i].items_add_up]
    if trusted and len({k for _, k in trusted}) == 1:
        return trusted[0][0], False, True
    counts = {k: keys.count(k) for k in keys}
    top = max(counts, key=lambda k: counts[k])
    if counts[top] * 2 > len(present):
        return present[keys.index(top)][0], False, True
    return present[0][0], False, True


def crosscheck(reads: Sequence[ViewRead]) -> Crosscheck:
    """Decide what the receipt says from every view's read. One view decides
    nothing: its read is the receipt, as it always was."""
    if not reads:
        raise ValueError("crosscheck needs at least one read")
    values: dict[str, object] = {}
    agreed: list[str] = []
    differed: dict[str, tuple[object, ...]] = {}
    picked: dict[str, int | None] = {}
    for name in FIELDS:
        index, same, differs = _pick(name, reads)
        picked[name] = index
        values[name] = getattr(reads[index], name) if index is not None else None
        if same:
            agreed.append(name)
        if differs:
            differed[name] = tuple(getattr(r, name) for r in reads)
    if "total" in differed:
        chosen = picked["total"]
    else:
        # The totals agree: keep the line items of a view that checks out.
        chosen = next((i for i, r in enumerate(reads) if r.items_add_up), 0)
    assert chosen is not None  # every read has a total
    return Crosscheck(
        chosen=chosen,
        values=values,
        agreed=tuple(agreed),
        differed=differed,
        views=len(reads),
    )
