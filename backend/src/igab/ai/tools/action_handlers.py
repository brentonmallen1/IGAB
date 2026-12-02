"""The tools that propose a change. Shape in, one service call, shape out.

Like the lookups beside them these write no SQL and apply nothing: each one
resolves what the model named into something exact, hands it to
`ActionService.propose`, and tells the model what became of it. Whether that
is "waiting for the person" or "done" was decided by a setting, never by the
model — see `ai/actions.py`.

Every reply is written to be read by a small model: the status first, then
one sentence saying what it may and may not now claim.
"""

from typing import Any

from igab.ai import actions as rules
from igab.ai.tools.context import ToolContext
from igab.ai.tools.shape import money
from igab.domain.drains import TBA_LABEL
from igab.guide import wishlist as wish_rules

_NOT_HERE = {
    "status": "not_allowed",
    "note": "Changes to the budget are not available here. Tell the person what to do instead.",
}


async def _envelopes(ctx: ToolContext) -> list[rules.Envelope]:
    pairs = await ctx.categories.get_all_with_group_names(ctx.budget_id)
    return [rules.Envelope(id=cat.id, name=cat.name, group=group) for cat, group in pairs]


def _side(name: str | None, envelopes: list[rules.Envelope]) -> rules.Envelope | None:
    """An envelope, or None for Ready to Assign."""
    if name is None or rules.is_ready_to_assign(name):
        return None
    return rules.resolve_envelope(name, envelopes)


def _ids(envelope: rules.Envelope | None, side: str) -> dict[str, Any]:
    return {
        f"{side}_category_id": str(envelope.id) if envelope else None,
        f"{side}_name": envelope.name if envelope else TBA_LABEL,
    }


async def _propose(ctx: ToolContext, kind: str, params: dict[str, Any]) -> dict:
    """Hand a fully resolved proposal over and report what happened to it."""
    assert ctx.actions is not None
    action = await ctx.actions.propose(kind, params)
    what = rules.sentence(kind, params)
    if action is None:
        return {
            "status": "not_allowed",
            "note": (
                "This household does not let the assistant make this kind of "
                "change. Nothing changed. Tell the person how to do it themselves."
            ),
        }
    from igab.services.ai_actions import served

    result: dict[str, Any] = {"action": served(action)}
    if action.status == rules.APPLIED:
        result |= {"status": "applied", "done": what, "note": "This has been done."}
    elif action.status == rules.FAILED:
        result |= {
            "status": "failed",
            "error": action.error,
            "note": "Nothing changed. Tell the person why, in plain words.",
        }
    else:
        result |= {
            "status": "awaiting_confirmation",
            "proposed": what,
            "note": (
                "Nothing has changed yet. The person now sees this with Confirm and "
                "Cancel buttons. Say what you proposed and that it is waiting for "
                "them. Do not say it has been done."
            ),
        }
    return result


async def propose_move_money(ctx: ToolContext, args: dict) -> dict:
    if ctx.actions is None:
        return _NOT_HERE
    try:
        amount = rules.parse_amount(args.get("amount"))
        envelopes = await _envelopes(ctx)
        source = _side(args.get("from_envelope"), envelopes)
        target = _side(args.get("to_envelope"), envelopes)
        month = rules.parse_month(args.get("month"), ctx.today)
    except ValueError as exc:
        return {"status": "not_proposed", "error": str(exc)}
    if (source.id if source else None) == (target.id if target else None):
        return {"status": "not_proposed", "error": "Choose two different envelopes."}
    return await _propose(
        ctx,
        "move_money",
        {
            **_ids(source, "from"),
            **_ids(target, "to"),
            "amount": rules.cents(amount),
            "month": month.isoformat(),
        },
    )


async def propose_set_assigned(ctx: ToolContext, args: dict) -> dict:
    if ctx.actions is None:
        return _NOT_HERE
    try:
        raw = args.get("amount")
        # Zero is a real instruction here — "take everything back out".
        amount = rules.parse_amount(raw, allow_zero=True)
        target = _side(args.get("envelope"), await _envelopes(ctx))
        month = rules.parse_month(args.get("month"), ctx.today)
    except ValueError as exc:
        return {"status": "not_proposed", "error": str(exc)}
    if target is None:
        return {
            "status": "not_proposed",
            "error": f"{TBA_LABEL} has no assigned amount. Name an envelope.",
        }
    summary = await ctx.budgets.get_budget_summary(ctx.budget_id, month)
    previous = next(
        (b.assigned for b in summary.category_balances if b.category_id == target.id), None
    )
    if previous is None:
        return {"status": "not_proposed", "error": f"{target.name} is not in that month."}
    if previous == amount:
        return {
            "status": "not_proposed",
            "error": f"{target.name} is already assigned {money(amount)} that month.",
        }
    return await _propose(
        ctx,
        "set_assigned",
        {
            **_ids(target, "to"),
            "amount": rules.cents(amount),
            "previous": rules.cents(previous),
            "month": month.isoformat(),
        },
    )


async def propose_add_wish(ctx: ToolContext, args: dict) -> dict:
    """Put something on the wishlist instead of buying it now."""
    if ctx.actions is None:
        return _NOT_HERE
    name = " ".join(str(args.get("name") or "").split())
    if not name:
        return {"status": "not_proposed", "error": "Name the thing to add to the wishlist."}
    try:
        cost = rules.parse_amount(args.get("cost", 0), allow_zero=True)
        days = wish_rules.cooling_days_arg(args.get("cooling_days"))
    except ValueError as exc:
        return {"status": "not_proposed", "error": str(exc)}
    if not await ctx.wishlist.enabled(ctx.budget_id):
        return {
            "status": "not_proposed",
            "error": "The wishlist is switched off for this budget. It is turned on in Settings.",
        }
    why = " ".join(str(args.get("why") or "").split())[: wish_rules.WAIT_REASON_MAX]
    return await _propose(
        ctx,
        "add_wish",
        {
            "to_name": name[:200],
            "amount": rules.cents(cost),
            # The day it is added: what its cooling-off counts from, fixed
            # now so confirming tomorrow does not move it.
            "month": ctx.today.replace(day=1).isoformat(),
            "added_on": ctx.today.isoformat(),
            "cooling_days": days,
            "wait_reason": why or None,
        },
    )


async def propose_cover_overspending(ctx: ToolContext, args: dict) -> dict:
    if ctx.actions is None:
        return _NOT_HERE
    try:
        envelopes = await _envelopes(ctx)
        target = _side(args.get("envelope"), envelopes)
        source = _side(args.get("from_envelope"), envelopes)
        month = rules.parse_month(args.get("month"), ctx.today)
    except ValueError as exc:
        return {"status": "not_proposed", "error": str(exc)}
    if target is None:
        return {"status": "not_proposed", "error": "Name the overspent envelope to cover."}
    if source is not None and source.id == target.id:
        return {"status": "not_proposed", "error": "Choose two different envelopes."}
    # The amount is the budget's own figure for how far over the envelope is,
    # never the model's arithmetic.
    preview = await ctx.budgets.cover_overspent_preview(ctx.budget_id, month)
    short = next((i.overspent for i in preview.items if i.category_id == target.id), None)
    if not short or short <= 0:
        return {
            "status": "not_proposed",
            "error": f"{target.name} is not overspent in that month. Nothing to cover.",
        }
    return await _propose(
        ctx,
        "cover_overspending",
        {
            **_ids(source, "from"),
            **_ids(target, "to"),
            "amount": rules.cents(short),
            "month": month.isoformat(),
        },
    )
