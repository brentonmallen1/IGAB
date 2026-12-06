"""The wishlist, for the chat: what is on it, and what a purchase is beside it.

Read-only, and through `WishlistService.overview` — the same call the
wishlist page makes — so an item's cool-off, its envelope and its priority
are the page's figures and not a second calculation of them.
"""

import re
from decimal import Decimal
from typing import Any

from igab.ai import actions as rules
from igab.ai.people import owns
from igab.ai.purchase import purchase_impact as impact_of
from igab.ai.tools.action_handlers import envelopes, reading_side
from igab.ai.tools.context import ToolContext
from igab.ai.tools.handlers import _enum, month_grid
from igab.ai.tools.shape import DEFAULT_ROW_LIMIT, money, with_notes
from igab.domain.enums import TargetType
from igab.domain.price_seen import HAND
from igab.repositories.ai_chat_repo import AIChatRepository

WISH_STATUSES = ("wanted", "bought", "let_go")

_OFF = {
    "enabled": False,
    "note": "The wishlist is switched off for this budget, so there are no wishes to list.",
}


#: What a wish with no one person's name on it is called.
HOUSEHOLD = "household"


async def _owners(ctx: ToolContext, rows: list[dict[str, Any]]) -> dict[Any, str]:
    """What to call each person a wish belongs to, or who entered one of
    its prices, members or not."""
    ids = {row["owner_user_id"] for row in rows if row.get("owner_user_id")}
    for row in rows:
        seen = row.get("price_seen") or {}
        for point in (seen, seen.get("earlier") or {}):
            if point.get("user_id"):
                ids.add(point["user_id"])
    return await AIChatRepository(ctx.session).names_of(ids)


def _price_point(point: dict[str, Any], names: dict[Any, str]) -> dict[str, Any]:
    """A price seen, as the model reads it: the figure, the day, and where it
    came from — the wish's page, or a person who saw it and where."""
    out: dict[str, Any] = {
        "price": money(point["price"]),
        "currency": point["currency"],
        "on": (point.get("seen_on") or point["seen_at"].date()).isoformat(),
    }
    if point.get("source") == HAND:
        who = names.get(point.get("user_id"), "someone in the household")
        out["from"] = f"entered by hand by {who}"
        if point.get("note"):
            out["where"] = point["note"]
    else:
        out["from"] = "the wish's page"
    return out


def _wish(row: dict[str, Any], owners: dict[Any, str], tags: dict[Any, str]) -> dict[str, Any]:
    """One item as the model reads it: whose it is, what it costs, where it
    would come out of, its cool-off, and why it is being waited on."""
    envelope = row.get("envelope")
    out: dict[str, Any] = {
        "name": row["name"],
        "owner": owners.get(row.get("owner_user_id"), HOUSEHOLD),
        "price": money(row["price"]),
        "status": row["status"],
        "added_on": row["added_on"].isoformat() if row.get("added_on") else None,
        "envelope": envelope["name"] if envelope else None,
    }
    if row.get("vendor"):
        out["vendor"] = row["vendor"]
    named = [tags[t] for t in row.get("tag_ids") or [] if t in tags]
    if named:
        out["tags"] = named
    cooling = row.get("cooling") or {}
    if cooling.get("days_left"):
        out["cooling_until"] = cooling["until"].isoformat()
    if row.get("wait_reason"):
        out["wait_reason"] = row["wait_reason"]
    seen = row.get("price_seen")
    if seen:
        # What the household itself saw — its page when someone read it, or a
        # price someone entered — never a price history from anywhere else.
        out["price_seen"] = _price_point(seen, owners)
        if seen["earlier"]:
            out["price_seen"]["before"] = _price_point(seen["earlier"], owners)
    if row.get("is_priority"):
        out["priority"] = True
    for ended in ("bought_on", "let_go_on"):
        if row.get(ended):
            out[ended] = row[ended].isoformat()
    if row.get("let_go_reason"):
        out["let_go_reason"] = row["let_go_reason"]
    return out


async def _open_wishes(ctx: ToolContext, *, same_as: Any = None) -> list[dict[str, Any]] | None:
    """Open wishes, shaped, or None when the wishlist is off.

    ``same_as`` is an envelope's id: wishes funded from it are marked, by id
    and not by name, because two groups can each hold an envelope called the
    same thing.
    """
    view = await ctx.wishlist.overview(ctx.budget_id, ctx.today)
    if not view["enabled"]:
        return None
    wanted = [row for row in view["items"] if row["status"] == "wanted"]
    owners = await _owners(ctx, wanted)
    tags = {t["id"]: t["name"] for t in view["tags"]}
    return [
        _wish(row, owners, tags)
        | ({"same_envelope": True} if same_as and _envelope_id(row) == same_as else {})
        for row in wanted
    ]


def _envelope_id(row: dict[str, Any]) -> Any:
    envelope = row.get("envelope")
    return envelope["category_id"] if envelope else None


async def list_wishes(ctx: ToolContext, args: dict) -> dict:
    view = await ctx.wishlist.overview(ctx.budget_id, ctx.today)
    if not view["enabled"]:
        return dict(_OFF)
    status = _enum(args, "status", WISH_STATUSES) or "wanted"
    picked = [row for row in view["items"] if row["status"] == status]
    owners = await _owners(ctx, picked)
    tags = {t["id"]: t["name"] for t in view["tags"]}
    rows = [_wish(row, owners, tags) for row in picked]
    search = str(args.get("search") or "").strip().casefold()
    if search:
        rows = [r for r in rows if search in r["name"].casefold()]
    result: dict[str, Any] = {
        "enabled": True,
        "status": status,
        "total_wishes": len(rows),
        "wishes": rows[:DEFAULT_ROW_LIMIT],
    }
    if len(rows) > DEFAULT_ROW_LIMIT:
        with_notes(
            result,
            f"Only the first {DEFAULT_ROW_LIMIT} of {len(rows)} are listed. Narrow it with search.",
        )
    return with_notes(
        result,
        "owner: whose item it is; household = everyone's. A person's own items are "
        "the ones with their name, and the household's are theirs too. envelope: "
        "the one it would come out of, if named. priority: its owner's one "
        "priority. cooling_until appears only while an item is still cooling off.",
    )


#: Words that mark money being kept rather than spent, in an envelope's name
#: or its group's: "Savings Goals / Vacation" is funded monthly like any
#: other envelope, and "General Savings" has no target at all, so a target
#: alone missed both. Only keeps it from being offered unasked; it can still
#: be named.
_KEPT = re.compile(
    r"\b(?:savings?|fund|funds|invest\w*|retire\w*|emergency|goals?|sinking)\b", re.I
)


def _kept(name: str, group: str) -> bool:
    return bool(_KEPT.search(name) or _KEPT.search(group))


def spendable(
    grid: dict[str, Any], asker: str | None, set_aside: frozenset[str] = frozenset()
) -> list[dict[str, Any]]:
    """The month's envelopes money could be spent from, with what they have
    and whether each is the asker's own (`people.owns`, the rule the
    snapshot's own_envelopes uses).

    Never income or a card's or a debt's payment (`reserved_for`). Nor,
    unless it is the asker's own, money with another job: tagged savings, an
    envelope in ``set_aside`` ("Group / Name": saving toward a balance or
    paying a scheduled bill), or one whose name marks money being kept. Told
    only that an envelope could pay, a small model offered the emergency fund
    and the electric bill for a pair of headphones, whatever it was told
    about choosing. Their own stays: "my fun money" is where a person looks
    first, even when a subscription comes out of it. Any envelope can still
    be named, and is then weighed like any other.
    """

    def has_a_job(row: dict[str, Any], group: str) -> bool:
        return (
            bool(row.get("savings"))
            or f"{group} / {row['category']}" in set_aside
            or _kept(row["category"], group)
        )

    rows = [
        (row, group["group"])
        for group in grid["groups"]
        for row in group["categories"]
        if row.get("available") is not None
        and not row.get("not_assignable")
        and not row.get("reserved_for")
    ]
    out = []
    for row, group in rows:
        own = bool(asker) and owns(asker or "", row["category"], group)
        if own or not has_a_job(row, group):
            out.append(
                {"name": row["category"], "group": group, "available": row["available"], "own": own}
            )
    return out


async def set_aside(ctx: ToolContext, known: list[rules.Envelope]) -> frozenset[str]:
    """The envelopes whose money already has a job: those with a target to
    keep a balance (savings), and those a scheduled payment comes out of
    (bills)."""
    by_id = {e.id: f"{e.group} / {e.name}" for e in known}
    saving = {
        t.category_id
        for t in await ctx.targets.get_by_category_ids(list(by_id))
        if t.target_type == TargetType.SAVINGS_BALANCE
    }
    bills = {
        s.category_id
        for s in await ctx.scheduled.get_all(ctx.budget_id)
        if s.category_id is not None and s.amount < 0
    }
    return frozenset(by_id[i] for i in saving | bills if i in by_id)


async def purchase_impact(ctx: ToolContext, args: dict) -> dict:
    try:
        amount = rules.parse_amount(args.get("amount"))
    except ValueError as exc:
        return {"error": str(exc)}
    grid = await month_grid(ctx, ctx.today.replace(day=1))
    try:
        known = await envelopes(ctx)
        found = reading_side(args.get("envelope"), known)
    except rules.NotAnEnvelope as exc:
        return {"error": str(exc)}
    envelope = None
    if found is not None:
        row = next(
            (
                r
                for g in grid["groups"]
                if g["group"] == found.group
                for r in g["categories"]
                if r["category"] == found.name
            ),
            None,
        )
        if row is None or row["available"] is None:
            return {"error": f"{found.name} holds no spendable balance this month."}
        envelope = {
            "name": found.name,
            "group": found.group,
            "available": row["available"],
        }
    wishes = await _open_wishes(ctx, same_as=found.id if found else None)
    result = impact_of(
        amount,
        ready_to_assign=Decimal(str(grid["ready_to_assign"])),
        envelope=envelope,
        wishes=wishes or [],
        candidates=spendable(grid, ctx.asker, await set_aside(ctx, known)),
    )
    result["month"] = grid["month"]
    asked = str(args.get("envelope") or "").strip()
    if found is not None and asked.casefold() != found.name.casefold():
        # Said loosely and taken to mean this one: the answer names it, so a
        # wrong guess is seen rather than believed.
        result["envelope_understood_as"] = f"{found.group} / {found.name}"
    if wishes is None:
        with_notes(result, "The wishlist is switched off, so no wishes are compared.")
    return result
