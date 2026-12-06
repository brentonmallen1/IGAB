"""What buying something would do to the budget and to the wishlist.

"I'm thinking of buying this, what's the impact?" has an answer made of
figures the app already serves: what the envelope has, what is unassigned,
what each item still wanted costs. This arranges them around one amount. It decides
nothing and recommends nothing — whether to buy is the person's, and the
assistant is told as much.

Pure: figures in, figures out, so every case is a test with no database.
"""

from collections.abc import Sequence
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


#: How many of the asker's own envelopes, and how many others that could pay
#: in full, are offered. Enough to choose from; a budget's every envelope
#: would bury the few that fit.
OWN_OFFERED = 6
OTHERS_OFFERED = 8
#: How many envelopes are offered to make up what a split leaves short.
TOPUPS_OFFERED = 3


def _cents(value: Any) -> Decimal:
    return quantize_cents(Decimal(str(value)))


def _label(row: dict[str, Any]) -> str:
    """ "Group / Name", unambiguous where two groups share a name."""
    return f"{row['group']} / {row['name']}" if row.get("group") else row["name"]


def _row(row: dict[str, Any], amount: Decimal) -> dict[str, Any]:
    """One envelope that could pay: what it has and what it would have after."""
    available = _cents(row["available"])
    out: dict[str, Any] = {
        "envelope": _label(row),
        "available": float(available),
        "available_after": float(available - amount),
        "covers_it": available >= amount,
    }
    if row.get("own"):
        out["own"] = True
    return out


def could_pay(
    amount: Decimal, candidates: list[dict[str, Any]], *, besides: str | None = None
) -> list[dict[str, Any]]:
    """The envelopes worth weighing for a purchase, figures worked out.

    The asker's own envelopes first, whether or not they cover it — "my fun
    money" is the first place a person looks, and that it falls short is the
    fact they need. Then the other envelopes that could pay in full, the
    closest fit first: the smallest balance that covers it. Fullest first
    kept eight $900 sinking funds and dropped the $310 Electronics envelope
    a $249 pair of headphones was for. Which of those fits the purchase is the model's to judge
    (Electronics for headphones, never the mortgage); the arithmetic is not.
    ``besides`` leaves out the envelope already named.
    """
    rows = [c for c in candidates if _label(c) != besides]
    own = [c for c in rows if c.get("own")][:OWN_OFFERED]
    others = sorted(
        (c for c in rows if not c.get("own") and _cents(c["available"]) >= amount),
        key=lambda c: (_cents(c["available"]), _label(c)),
    )[:OTHERS_OFFERED]
    return [_row(c, amount) for c in own + others]


def split(
    amount: Decimal,
    base: dict[str, Any],
    candidates: list[dict[str, Any]],
    ready_to_assign: Decimal,
) -> dict[str, Any] | None:
    """Take what ``base`` has and the rest from somewhere that can spare it.

    None when ``base`` covers it or has nothing to give. The rest is offered
    from the other envelopes that hold enough, closest fit first, and from Ready
    to Assign when it does.
    """
    has = _cents(base["available"])
    if has <= 0 or has >= amount:
        return None
    rest = amount - has
    tops = sorted(
        (c for c in candidates if _label(c) != _label(base) and _cents(c["available"]) >= rest),
        key=lambda c: (_cents(c["available"]), _label(c)),
    )[:TOPUPS_OFFERED]
    out: dict[str, Any] = {
        "first": _label(base),
        "takes_all_of_it": float(has),
        "rest": float(rest),
        "rest_from": [
            {
                "envelope": _label(c),
                "available": float(_cents(c["available"])),
                "available_after": float(_cents(c["available"]) - rest),
            }
            for c in tops
        ],
    }
    rta = quantize_cents(ready_to_assign)
    if rta >= rest:
        out["or_rest_from_ready_to_assign"] = {
            "ready_to_assign": float(rta),
            "ready_to_assign_after": float(rta - rest),
        }
    return out


def _ways(
    amount: Decimal,
    envelope: dict[str, Any] | None,
    candidates: list[dict[str, Any]],
    ready_to_assign: Decimal,
) -> dict[str, Any]:
    """`could_pay`, and a `split` from the named envelope — or, with none
    named, the asker's fullest own one — when it cannot cover it alone."""
    if not candidates:
        return {}
    named = _label(envelope) if envelope is not None else None
    out: dict[str, Any] = {"could_pay": could_pay(amount, candidates, besides=named)}
    base = envelope
    if base is None:
        own = [c for c in candidates if c.get("own") and _cents(c["available"]) > 0]
        base = max(own, key=lambda c: _cents(c["available"]), default=None)
    worked = split(amount, base, candidates, ready_to_assign) if base else None
    if worked:
        out["split"] = worked
    return out


def purchase_impact(
    amount: Decimal,
    *,
    ready_to_assign: Decimal,
    envelope: dict[str, Any] | None,
    wishes: list[dict[str, Any]],
    candidates: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """The figures around a purchase of ``amount``.

    ``envelope`` is the row the money would come from — ``{"name", "group",
    "available"}`` — or None when no envelope was named, in which case the
    comparison is with Ready to Assign. ``wishes`` are open wishes as
    ``list_wishes`` shapes them; one that draws on that same envelope carries
    ``same_envelope``, decided by the caller, who knows which envelope is
    which — two groups can each have an envelope of one name.

    ``candidates`` are the month's spendable envelopes, ``{"name", "group",
    "available", "own"}``, ``own`` when it is the asker's. From them: the
    envelopes that could pay (`could_pay`), and when the named envelope — or,
    with none named, the asker's fullest own one — cannot cover it alone, a
    worked split (`split`). Every figure an answer needs is here, so it never
    does arithmetic of its own.
    """
    amount = quantize_cents(amount)
    out: dict[str, Any] = {"amount": float(amount)}
    out.update(_ways(amount, envelope, list(candidates), ready_to_assign))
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
        cost = Decimal(str(wish.get("price") or 0))
        row: dict[str, Any] = {"name": wish["name"], "price": float(cost)}
        share = _share(amount, cost)
        if share is not None:
            row["this_purchase_as_percent_of_price"] = share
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
        "These are figures, not advice; whether to buy is theirs to decide. "
        "Quote them as given and do no arithmetic of your own. could_pay lists "
        "the asker's own envelopes (own) and others that could cover it: "
        "suggest only those whose purpose fits this purchase, never a bill, a "
        "savings goal or a debt payment unless they ask. split is the worked "
        "way to use what one envelope has and take the rest from another."
    )
    return out
