"""The wishlist, for the chat: what is on it, and what a purchase is beside it.

Read-only, and through `WishlistService.overview` — the same call the
wishlist page makes — so a wish's reach, its cooling-off and its envelope are
the page's figures and not a second calculation of them.
"""

from typing import Any

from igab.ai import actions as rules
from igab.ai.purchase import purchase_impact as impact_of
from igab.ai.tools.context import ToolContext
from igab.ai.tools.handlers import _enum, month_grid
from igab.ai.tools.shape import DEFAULT_ROW_LIMIT, money, with_notes

WISH_STATUSES = ("open", "done", "dropped")

_OFF = {
    "enabled": False,
    "note": "The wishlist is switched off for this budget, so there are no wishes to list.",
}


def _wish(row: dict[str, Any]) -> dict[str, Any]:
    """One wish as the model reads it: what it costs, where its money is,
    how close it is, and why it is being waited on."""
    out: dict[str, Any] = {
        "name": row["name"],
        "cost": money(row["cost"]),
        "status": row["status"],
        "added_on": row["added_on"].isoformat() if row.get("added_on") else None,
        "envelope": row["funding"]["category_name"],
    }
    if row.get("cooling"):
        out["cooling_until"] = row["cooling_until"].isoformat()
    if row.get("wait_reason"):
        out["wait_reason"] = row["wait_reason"]
    if row.get("is_priority"):
        out["top_priority"] = True
    reach = row.get("reach")
    if reach:
        out["reach"] = {
            "state": reach["state"],
            "months": reach["months"],
            "date": reach["date"].isoformat() if reach.get("date") else None,
            "progress": money(reach["progress"]),
        }
    for ended in ("done_at", "dropped_at"):
        if row.get(ended):
            out[ended] = row[ended].isoformat()
    return out


async def _open_wishes(ctx: ToolContext) -> list[dict[str, Any]] | None:
    """Open wishes, shaped, or None when the wishlist is off."""
    view = await ctx.wishlist.overview(ctx.budget_id, ctx.today)
    if not view["enabled"]:
        return None
    return [_wish(row) for row in view["items"]]


async def list_wishes(ctx: ToolContext, args: dict) -> dict:
    view = await ctx.wishlist.overview(ctx.budget_id, ctx.today)
    if not view["enabled"]:
        return dict(_OFF)
    status = _enum(args, "status", WISH_STATUSES) or "open"
    pool = view["items"] if status == "open" else view["history"]
    rows = [_wish(row) for row in pool if row["status"] == status]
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
        "reach.state: now = the money is there; months = that many months away at "
        "the current rate; no_rate = nothing is being set aside; unlinked = no "
        "envelope. cooling_until appears only while a wish is still cooling off.",
    )


async def purchase_impact(ctx: ToolContext, args: dict) -> dict:
    try:
        amount = rules.parse_amount(args.get("amount"))
    except ValueError as exc:
        return {"error": str(exc)}
    grid = await month_grid(ctx, ctx.today.replace(day=1))
    envelope = None
    named = args.get("envelope")
    if isinstance(named, str) and named.strip() and not rules.is_ready_to_assign(named):
        pairs = await ctx.categories.get_all_with_group_names(ctx.budget_id)
        try:
            found = rules.resolve_envelope(
                named, [rules.Envelope(c.id, c.name, group) for c, group in pairs]
            )
        except rules.NotAnEnvelope as exc:
            return {"error": str(exc)}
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
        envelope = {"name": found.name, "available": row["available"]}
    wishes = await _open_wishes(ctx)
    result = impact_of(
        amount,
        ready_to_assign=rules.Decimal(str(grid["ready_to_assign"])),
        envelope=envelope,
        wishes=wishes or [],
    )
    result["month"] = grid["month"]
    if wishes is None:
        with_notes(result, "The wishlist is switched off, so no wishes are compared.")
    return result
