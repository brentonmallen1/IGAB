"""What buying something would do to the budget and to the wishlist.

"I'm thinking of buying this, what's the impact?" has an answer made of
figures the app already serves: what the envelope has, what is unassigned,
what each open wish costs. This arranges them around one amount. It decides
nothing and recommends nothing — whether to buy is the person's, and the
assistant is told as much.

Pure: figures in, figures out, so every case is a test with no database.
"""

from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from igab.domain.money import quantize_cents

#: How many wishes are compared: the first few in the household's own
#: priority order, which is the order they arrive in. The rest are counted,
#: not dropped silently.
WISHES_SHOWN = 8


def _share(amount: Decimal, of: Decimal) -> int | None:
    """``amount`` as a whole percentage of ``of``, or None when there is
    nothing to be a share of."""
    if of <= 0:
        return None
    # Half up, stated: 12.5% reads as 13%, whatever the decimal context says.
    return int((amount * 100 / of).to_integral_value(rounding=ROUND_HALF_UP))


def purchase_impact(
    amount: Decimal,
    *,
    ready_to_assign: Decimal,
    envelope: dict[str, Any] | None,
    wishes: list[dict[str, Any]],
) -> dict[str, Any]:
    """The figures around a purchase of ``amount``.

    ``envelope`` is the row the money would come from — ``{"name",
    "available"}`` — or None when no envelope was named, in which case the
    comparison is with Ready to Assign. ``wishes`` are open wishes as
    ``list_wishes`` shapes them; one that draws on that same envelope carries
    ``same_envelope``, decided by the caller, who knows which envelope is
    which — two groups can each have an envelope of one name.
    """
    amount = quantize_cents(amount)
    out: dict[str, Any] = {"amount": float(amount)}
    if envelope is not None:
        available = quantize_cents(Decimal(str(envelope["available"])))
        after = available - amount
        out["envelope"] = {
            "name": envelope["name"],
            "available": float(available),
            "available_after": float(after),
            # Stated, not left to subtraction: this is the line that matters.
            "would_overspend": after < 0,
        }
        if after < 0:
            out["envelope"]["short_by"] = float(-after)
    else:
        rta = quantize_cents(ready_to_assign)
        after = rta - amount
        out["ready_to_assign"] = float(rta)
        out["ready_to_assign_after"] = float(after)
        # Stated here too, for the same reason as the envelope's: a negative
        # Ready to Assign is money assigned that does not exist.
        out["would_go_negative"] = after < 0
        if after < 0:
            out["short_by"] = float(-after)

    compared = []
    for wish in wishes:
        cost = Decimal(str(wish.get("cost") or 0))
        row: dict[str, Any] = {"name": wish["name"], "cost": float(cost)}
        share = _share(amount, cost)
        if share is not None:
            row["this_purchase_as_percent_of_cost"] = share
        if envelope is not None and wish.get("same_envelope"):
            # The purchase and this wish would draw on the same money.
            row["funded_from_the_same_envelope"] = True
        for key in ("cooling_until", "wait_reason"):
            if wish.get(key):
                row[key] = wish[key]
        compared.append(row)
    out["open_wishes"] = compared[:WISHES_SHOWN]
    if len(compared) > WISHES_SHOWN:
        out["open_wishes_not_listed"] = len(compared) - WISHES_SHOWN
    out["note"] = (
        "These are figures, not advice. Say what the purchase would leave and "
        "what it is the size of beside their own wishes; whether to buy is "
        "theirs to decide."
    )
    return out
