"""What a purchase sits beside, on the wishlist and in the budget.

"Thinking of getting a camping stove from Trailhead, about $90" has an answer
made of figures the app already serves: the things already on the list like
it (`wishlist.similar_items`, `wishlist.from_same_vendor`) and how many are
still cooling off; the priority waiting on the same envelope and what the
purchase would leave toward it (`wishlist.priority_share`); what the envelope
has, or what is unassigned. This arranges them around one amount. It decides
nothing and recommends nothing — whether to buy is the person's — and it
never says a purchase is affordable: the wishlist exists to curb impulse
spending, and "you can afford it" is the opposite of a pause.

The envelopes the money could come from are offered on purpose, framed as
trades. Showing where the money would be pulled from, and what that envelope
then has left for its own job, is how the person sees that an item costs more
than its price: buying it means giving something up somewhere else.

Pure: figures in, figures out, so every case is a test with no database.
"""

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from igab.domain.money import quantize_cents
from igab.guide.wishlist import PriorityShare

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


def _envelope(envelope: dict[str, Any], amount: Decimal) -> dict[str, Any]:
    available = quantize_cents(Decimal(str(envelope["available"])))
    after = available - amount
    out: dict[str, Any] = {
        "name": envelope["name"],
        "available": float(available),
        "available_after": float(after),
        # Stated, not left to subtraction: this is the line that matters.
        "would_overspend": after < 0,
    }
    if after < 0:
        out["short_by"] = float(-after)
    if envelope.get("from_similar"):
        # Not named by the person: the envelope a similar item names.
        out["named_by"] = envelope["from_similar"]
    return out


def purchase_impact(
    amount: Decimal,
    *,
    ready_to_assign: Decimal,
    envelope: dict[str, Any] | None,
    similar: list[dict[str, Any]],
    priority: PriorityShare | None = None,
    priority_owner: str | None = None,
    candidates: Sequence[dict[str, Any]] = (),
) -> dict[str, Any]:
    """The figures around a purchase of ``amount``.

    ``envelope`` is the row the money would come from — ``{"name", "group",
    "available"}``, with ``from_similar`` naming the item whose envelope it
    is when the person named none — or None, when the comparison is with
    Ready to Assign.

    ``similar`` are the items still wanted that are like it, shaped as
    `list_wishes` shapes them with ``price`` the price now (a float) and
    ``like_it`` saying why (a close name, the same link, the same vendor).
    ``priority`` is `wishlist.priority_share` for the purchase as if it were
    an item of the asker's on that envelope — the same answer a card on the
    wishlist gives — and ``priority_owner`` whose it is, in words.

    ``candidates`` are the month's spendable envelopes, ``{"name", "group",
    "available", "own"}``, ``own`` when it is the asker's. From them: the
    envelopes that could pay (`could_pay`), and when the named envelope — or,
    with none named, the asker's fullest own one — cannot cover it alone, a
    worked split (`split`). Every figure an answer needs is here, so it never
    does arithmetic of its own.
    """
    amount = quantize_cents(amount)
    out: dict[str, Any] = {"amount": float(amount)}
    if similar:
        out["similar"] = similar
        out["similar_still_cooling"] = sum(1 for s in similar if s.get("cooling_days_left"))
        together = amount + sum((_cents(s["price"]) for s in similar), Decimal(0))
        # "Together with the stove that would be $598": stated, never summed
        # by the model.
        out["together_with_similar"] = float(together)
        tags = sorted({t for s in similar for t in s.get("tags") or []}, key=str.casefold)
        if tags:
            out["tags_on_similar"] = tags
    if priority is not None:
        out["priority_on_this_envelope"] = {
            "name": priority.name,
            "owner": priority_owner,
            "price": float(priority.price),
            "envelope_holds": float(priority.available),
            "left_toward_it_after": float(priority.left_after),
        }
    out.update(_ways(amount, envelope, list(candidates), ready_to_assign))
    if envelope is not None:
        out["envelope"] = _envelope(envelope, amount)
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
    out["note"] = (
        "These are figures, not advice; whether to buy is theirs to decide. "
        "Never say or imply they can afford it. Quote the figures as given and do "
        "no arithmetic of your own. Lead with similar: what is already on their "
        "wishlist like this, whose priority each is, and its cool-off (days left, "
        "or days past), then together_with_similar. If priority_on_this_envelope "
        "is present, say the purchase would come out of the envelope that "
        "priority waits on, what the envelope holds, and what it would leave "
        "toward the priority's price. Then offer to put it on the wishlist so it "
        "waits like the others (propose_add_wish, with tags_on_similar where they "
        "fit). could_pay lists the asker's own envelopes (own) and others the "
        "money could come from. Name each as a trade: what that envelope is for "
        "and what it would have left (available_after), so the cost reads as "
        "more than the price, since whatever pays for this is not there for its "
        "own purpose. Suggest only those whose purpose fits this purchase, never "
        "a bill, a savings goal or a debt payment unless they ask. split is the "
        "worked way to use what one envelope has and take the rest from another, "
        "and the same: say what each side gives up."
    )
    return out
