"""The tool implementations: shape in, existing service call, shape out.

Every function here is allowed to do exactly three things — read arguments,
call a service, and shape the reply. No queries. See `registry` for why, and
`tests/unit/test_ai_tools.py` for the check that keeps it true.
"""

from collections import defaultdict
from dataclasses import fields
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from igab.ai import actions as action_rules
from igab.ai.snapshot import MONTH_TOTALS
from igab.ai.tools.context import ToolContext
from igab.ai.tools.shape import (
    DEFAULT_ROW_LIMIT,
    clip,
    grouped_notes,
    money,
    ranked,
    summarize_if_large,
    with_notes,
)
from igab.domain.activity_class import SPENDING_WITH_SAVINGS_CLASSES
from igab.repositories.txn_filters import ListingOrder
from igab.repositories.txn_query import MAX_GROUPS, TransactionFilters, UnknownDimension

#: Ceiling on any `months` argument, matching the reports router's own bound.
MAX_MONTHS = 600


def _months(args: dict, default: int = 12) -> int:
    raw = args.get("months", default)
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return default
    return max(1, min(MAX_MONTHS, value))


def _date(args: dict, key: str, fallback: date) -> date:
    """A date argument, falling back when the model wrote something else.

    Small models answer "last month" here. Falling back beats raising: the
    resolved value is recorded on the call, so a wrong range is visible in the
    transparency view rather than turning into an error the user cannot read.
    """
    parsed = _opt_date(args, key)
    return parsed if parsed is not None else fallback


def _opt_date(args: dict, key: str) -> date | None:
    raw = args.get(key)
    if not isinstance(raw, str):
        return None
    return action_rules.read_date(raw)


async def month_grid(ctx: ToolContext, month: date) -> dict:
    """One month's grid, whole.

    Two calls, not one: the summary carries the figures but neither the
    envelope's name nor whether money can be assigned into it, and the
    categories carry both. This is the same join the month endpoint does.

    Unsized, because it has two readers: the lookup below, which cuts it to
    fit the window, and the snapshot the chat is given up front
    (`ai/snapshot.py`), which keeps only the totals and what is overspent.
    """
    summary = await ctx.budgets.get_budget_summary(ctx.budget_id, month)
    pairs = await ctx.categories.get_all_with_group_names(ctx.budget_id)
    reserved = await ctx.categories.reserved_ids(ctx.budget_id)
    meta: dict[Any, dict[str, Any]] = {
        cat.id: {
            "name": cat.name,
            "group": group,
            "is_assignable": bool(getattr(cat, "is_assignable", True)),
            # Money already promised (a card's or a debt's payment), or kept
            # as savings (its Savings or Emergency fund tag).
            "reserved_for": reserved.get(cat.id),
            "savings": getattr(cat, "savings_role", "none") not in (None, "none"),
        }
        for cat, group in pairs
    }

    # Grouped, and only the unusual flags spelled out. A flat row per
    # envelope repeating its group name and two booleans was ~150 characters
    # each, and a budget with 188 envelopes tripped the size fallback — the
    # model was told "too large, ask narrower" and said there were too many
    # categories to list. Half the characters say the same thing.
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for balance in summary.category_balances:
        info = meta.get(balance.category_id)
        if info is None:
            continue
        # Income envelopes: the grid deliberately shows no assigned/available
        # figure for these, because the number is a lifetime accumulation
        # rather than a month's budget. A tool that reported it would show
        # something the user has never seen in the app.
        system = balance.in_system_group
        row: dict[str, Any] = {
            "category": info["name"],
            "assigned": None if system else money(balance.assigned),
            "activity": money(balance.activity),
            "available": None if system else money(balance.available),
        }
        if not info["is_assignable"]:
            row["not_assignable"] = True
        if info["reserved_for"]:
            row["reserved_for"] = info["reserved_for"]
        if info["savings"]:
            row["savings"] = True
        if (not system) and balance.available < 0:
            row["overspent"] = True
        groups[info["group"]].append(row)

    return {
        "month": month.isoformat(),
        "ready_to_assign": money(summary.to_be_assigned),
        "total_assigned": money(summary.total_assigned),
        "total_activity": money(summary.total_activity),
        "total_overspent": money(summary.total_overspent),
        "overspent_count": summary.overspent_count,
        "note": (
            "Envelopes are listed under their group. An envelope marked "
            "not_assignable cannot receive money; one marked overspent "
            "has a negative available. reserved_for names money already "
            "promised (a card's or a debt's payment); savings marks money "
            "being kept, by its Savings or Emergency fund tag."
        ),
        "groups": [{"group": name, "categories": rows} for name, rows in groups.items()],
    }


async def get_budget_month(ctx: ToolContext, args: dict) -> dict:
    """The month grid, cut to its totals when it is too large to send."""
    month = _date(args, "month", ctx.today).replace(day=1)
    return summarize_if_large(
        await month_grid(ctx, month),
        keep=MONTH_TOTALS,
        max_chars=ctx.result_max_chars,
    )


async def list_categories(ctx: ToolContext, args: dict) -> dict:
    pairs = await ctx.categories.get_all_with_group_names(ctx.budget_id)
    rows = [
        {
            "name": cat.name,
            "group": group,
            "is_assignable": bool(getattr(cat, "is_assignable", True)),
        }
        for cat, group in pairs
    ]
    return clip(rows, limit=200)


async def list_accounts(ctx: ToolContext, args: dict) -> dict:
    accounts = await ctx.accounts.get_all(ctx.budget_id)
    rows = [
        {
            "name": a.name,
            "type": a.account_type,
            "on_budget": bool(getattr(a, "on_budget", True)),
            "closed": bool(getattr(a, "is_closed", False)),
        }
        for a in accounts
    ]
    return clip(rows, limit=100)


async def get_data_range(ctx: ToolContext, args: dict) -> dict:
    result = await ctx.reports.available_range(ctx.budget_id, ctx.today)
    earliest = result.get("earliest_month")
    return {
        "earliest_month": earliest.isoformat() if isinstance(earliest, date) else None,
        "months_available": result.get("months_available", 0),
    }


async def spending_by_category(ctx: ToolContext, args: dict) -> dict:
    start = _date(args, "start_date", ctx.today.replace(day=1))
    end = _date(args, "end_date", ctx.today)
    # The default answer is day-to-day spending only. Saying so matters: a
    # mortgage principal payment is real money out that this deliberately
    # excludes, and a model that does not know will under-report.
    include_savings = bool(args.get("include_savings"))
    classes = list(SPENDING_WITH_SAVINGS_CLASSES) if include_savings else None
    rows, total = await ctx.reports.spending_by_category(
        ctx.budget_id, start, end, include_classes=classes
    )
    shaped = [
        {"category": r["name"], "group": r["group_name"], "total": money(r["total"])} for r in rows
    ]
    result = clip(shaped, total_amount=total)
    result["start_date"] = start.isoformat()
    result["end_date"] = end.isoformat()
    result["covers"] = (
        "spending, savings and debt payments" if include_savings else "day-to-day spending only"
    )
    return result


async def budget_vs_actual(ctx: ToolContext, args: dict) -> dict:
    start = _date(args, "start_date", ctx.today.replace(day=1))
    end = _date(args, "end_date", ctx.today)
    # Whole months: a plan is a month's, so the range is widened to the months
    # it touches, and the dates reported are the ones read.
    data = await ctx.reports.budget_vs_actual(ctx.budget_id, start, end, today=ctx.today)
    rows = [
        {
            "category": c["category_name"],
            "group": c["category_group_name"],
            # What the envelope started the range with, as the budget page
            # carries it: an envelope funded before the range and spent in it
            # is living off its balance, not overspending.
            "carried_in": money(c["carried_in"]) if c["carried_in"] is not None else None,
            "assigned": money(c["assigned"]),
            "moved_in": money(c["moved_in"]),
            "moved_out": money(c["moved_out"]),
            # carried_in + assigned + moved_in - moved_out: what it had to
            # spend, so the assistant never compares spending with `assigned`.
            "funded": money(c["funded"]),
            "spent": money(c["spent"]),
            # The budget page's Available at the end of the range.
            "left": money(c["left"]),
            # What Ready to Assign had to cover: the envelope went negative.
            "overspent": money(c["overspent"]),
        }
        for c in data["categories"]
    ]
    result = clip(rows)
    for key in ("assigned", "moved_in", "moved_out", "funded", "spent", "left", "overspent"):
        result[f"total_{key}"] = money(data[f"total_{key}"])
    result["start_date"] = data["start_date"].isoformat()
    result["end_date"] = data["end_date"].isoformat()
    return result


async def income_vs_expense(ctx: ToolContext, args: dict) -> dict:
    rows = await ctx.reports.income_vs_expense(ctx.budget_id, _months(args), ctx.today)
    shaped = [
        {
            "month": r["month"].isoformat() if isinstance(r["month"], date) else str(r["month"]),
            # The running month's figures are month-to-date, as the chart
            # labels them "so far" — said here in the anomaly tool's words.
            "month_still_running": r["partial_month"],
            "income": money(r["income"]),
            "expenses": money(r["expenses"]),
            "savings": money(r["savings"]),
            "savings_moved": money(r["savings_moved"]),
            "savings_held": money(r["savings_held"]),
            "net": money(r["net"]),
        }
        for r in rows
    ]
    return clip(shaped, limit=36)


async def savings_rate(ctx: ToolContext, args: dict) -> dict:
    data = await ctx.reports.savings_rate(ctx.budget_id, _months(args), ctx.today)
    summary = data.get("summary", {})
    return {
        "summary": {k: money(v) for k, v in summary.items()},
        "months": [
            {
                "month": m["month"].isoformat()
                if isinstance(m.get("month"), date)
                else str(m.get("month")),
                "income": money(m.get("income")),
                "savings": money(m.get("savings")),
                "savings_moved": money(m.get("savings_moved")),
                "savings_held": money(m.get("savings_held")),
                "savings_rate": m.get("savings_rate"),
                "month_still_running": m.get("partial_month"),
            }
            for m in data.get("months", [])[:36]
        ],
    }


#: What a model may put in `cleared`. Anything else is ignored rather than
#: passed through, so a hallucinated state cannot silently return nothing.
CLEARED_STATES = ("pending", "uncleared", "cleared", "reconciled")
DIRECTIONS = ("inflow", "outflow")
#: The orders a grouped query accepts; "value" is by size, largest first.
#: The registry's enum reads this, so the schema and the check cannot drift.
GROUP_ORDERS = ("value", "group", "rows")
#: The orders `search_transactions` offers: keys of `txn_filters.LISTING_ORDERS`,
#: read by the registry's enum. The schema offered "amount" for a long time
#: while the handler had nothing that sorted by it.
ROW_ORDERS: tuple[ListingOrder, ...] = ("date", "amount")


def _enum(args: dict, key: str, allowed: tuple[str, ...]) -> str | None:
    value = args.get(key)
    return value if isinstance(value, str) and value in allowed else None


async def _resolve_account(ctx: ToolContext, name: str):
    """Account name to id, case- and space-insensitively.

    Names, not ids: the registry's rule is that a model asked for a UUID
    invents one. An unmatched name returns None and the caller turns that
    into an empty result rather than silently searching everything.
    """
    wanted = name.strip().casefold()
    accounts = await ctx.accounts.get_all(ctx.budget_id, include_closed=True)
    for account in accounts:
        if account.name.casefold() == wanted:
            return account.id
    for account in accounts:
        if wanted in account.name.casefold():
            return account.id
    return None


async def _resolve_payee(ctx: ToolContext, name: str):
    wanted = name.strip().casefold()
    payees = await ctx.payees.get_all(ctx.budget_id)
    for payee in payees:
        if payee.name.casefold() == wanted:
            return payee.id
    for payee in payees:
        if wanted in payee.name.casefold():
            return payee.id
    return None


#: What `search_transactions` and `query_transactions` cover when the model
#: does not narrow them. One home: the registry's descriptions read it before
#: a call, and the result's `covers` repeats it after one.
DEFAULT_SCOPE = (
    "on-budget accounts only, leaving out transfers between the user's own "
    "accounts (a payment to a loan or investment account still counts, from "
    "the account it was paid from)"
)
#: How to see past the default, said where the model reads the scope.
WIDEN_SCOPE = (
    "Name an account (account_name) to see every row on it, tracking accounts "
    "included; set is_transfer to ask about transfers."
)


def _scope_covers(filters: TransactionFilters) -> str:
    """What the rows a result was built from cover, in words a model can repeat."""
    if not filters.on_budget_only:
        return "every row on the named account"
    if filters.cash_flow_only:
        return DEFAULT_SCOPE
    return "on-budget accounts only, transfers included as asked"


async def _filters_from_args(ctx: ToolContext, args: dict) -> tuple[TransactionFilters, list[str]]:
    """The one place a model's arguments become a filter set.

    Shared by `search_transactions` and `query_transactions` so the two
    cannot come to disagree about what "on the Sapphire Visa, uncleared,
    outflow only" selects — which is the whole reason the rollup and the
    listing were built on one clause underneath.

    **By default, the budget's own money** (`DEFAULT_SCOPE`): on-budget
    accounts, without transfers between the user's own accounts. Asked where
    a month's money went, the rollup ranked a tracking account's market
    adjustments and a mortgage payment's loan leg first, at three times the
    month's spending — rows no budget figure counts. Naming an account lifts
    both halves, as a report's account selection overrides its on-budget
    default (`txn_filters.account_scope`); passing `is_transfer` lifts the
    transfer half, since excluding transfers would contradict the question.

    The second return value is notes, one per name that matched nothing: that
    has to reach the model, because an empty result and "there is no such
    account" are different answers and it cannot tell them apart. A list, so
    a second unmatched name adds to the first rather than replacing it.
    """
    notes: list[str] = []
    category_ids = None
    name = args.get("category_name")
    if isinstance(name, str) and name.strip():
        resolved = await _resolve_category(ctx, name)
        # An unmatched name means "no such envelope", which must return
        # nothing — not silently widen to the whole budget.
        category_ids = [resolved] if resolved else []
        if not resolved:
            notes.append(f"No envelope matches {name!r}, so nothing was searched.")

    account_ids = None
    account_name = args.get("account_name")
    if isinstance(account_name, str) and account_name.strip():
        resolved_account = await _resolve_account(ctx, account_name)
        account_ids = [resolved_account] if resolved_account else []
        if not resolved_account:
            notes.append(f"No account matches {account_name!r}, so nothing was searched.")

    payee_ids = None
    payee_name = args.get("payee_name")
    if isinstance(payee_name, str) and payee_name.strip():
        resolved_payee = await _resolve_payee(ctx, payee_name)
        payee_ids = [resolved_payee] if resolved_payee else []
        if not resolved_payee:
            notes.append(f"No payee matches {payee_name!r}, so nothing was searched.")

    # An unmatched name selects nothing: `None` means "no filter", so the
    # empty list above is the only way to say "this matches no rows".
    transfer = args.get("is_transfer")
    is_transfer = transfer if isinstance(transfer, bool) else None
    named_account = account_ids is not None

    return (
        TransactionFilters(
            start_date=_opt_date(args, "start_date"),
            end_date=_opt_date(args, "end_date"),
            search=args.get("search") if isinstance(args.get("search"), str) else None,
            category_ids=category_ids,
            account_ids=account_ids,
            payee_ids=payee_ids,
            on_budget_only=not named_account,
            cash_flow_only=not named_account and is_transfer is None,
            uncategorized=bool(args.get("uncategorized")),
            unreconciled=bool(args.get("unreconciled")),
            cleared=_enum(args, "cleared", CLEARED_STATES),
            direction=_enum(args, "direction", DIRECTIONS),
            is_transfer=is_transfer,
            amount_min=_number(args.get("amount_min")),
            amount_max=_number(args.get("amount_max")),
        ),
        notes,
    )


async def search_transactions(ctx: ToolContext, args: dict) -> dict:
    """Wraps the register's own listing.

    `scope="leaf"` rather than the default `parent`: split legs are what carry
    categories, so a category-filtered search on the default scope would miss
    every split — which is exactly the bug `spending_insights` has.
    """
    filters, notes = await _filters_from_args(ctx, args)

    # Names, not ids: the listing does not eager-load these relationships, and
    # touching them would lazy-load — which raises under async. Two id->name
    # maps from repositories the context already holds is the cheap, correct
    # way to say "Cascade Market" instead of a UUID.
    payee_names = {p.id: p.name for p in await ctx.payees.get_all(ctx.budget_id)}
    category_names = {
        cat.id: cat.name for cat, _ in await ctx.categories.get_all_with_group_names(ctx.budget_id)
    }

    # Every field of the filter set, by name, rather than a hand-written
    # list: a field added to `TransactionFilters` and missed here would make
    # the listing and the rollup disagree, and the rollup reads them all.
    rows, total_count, total_amount = await ctx.transactions.list_for_budget(
        ctx.budget_id,
        **{f.name: getattr(filters, f.name) for f in fields(filters)},
        scope="leaf",
        order=next((o for o in ROW_ORDERS if o == args.get("order")), "date"),
        limit=DEFAULT_ROW_LIMIT,
    )
    shaped = [
        {
            "date": t.date.isoformat(),
            "payee": payee_names.get(t.payee_id),
            "amount": money(t.amount),
            "category": category_names.get(t.category_id),
            "memo": t.memo,
        }
        for t in rows
    ]
    result = clip(shaped, total_rows=total_count, total_amount=total_amount)
    result["covers"] = _scope_covers(filters)
    return with_notes(result, *notes)


async def query_transactions(ctx: ToolContext, args: dict) -> dict:
    """A rollup over the same rows `search_transactions` lists.

    The open-ended one: any of the filters, grouped by any dimension, under
    any aggregate. What makes that safe to hand a model is that none of it
    is SQL — `group_by` and `aggregate` are keys into vocabularies
    `txn_query` built, the budget comes from the request, and an unknown key
    is an error naming the legal ones rather than a guess.

    The total is a real GROUP BY, not a sum of the page: a model given the
    sum of the first 200 rows would report it as the answer. And a cut says
    what it cut — how many groups and what they come to — because a model
    handed the top 25 of 34 presented them as everything.
    """
    filters, notes = await _filters_from_args(ctx, args)
    group_by = args.get("group_by") or "category"
    aggregate = args.get("aggregate") or "sum"
    order = _enum(args, "order", GROUP_ORDERS) or "value"
    try:
        rolled = await ctx.transactions.grouped_totals(
            ctx.budget_id,
            group_by=group_by,
            aggregate=aggregate,
            filters=filters,
            order=order,
            # Raw: `group_limit` owns the default, the ceiling and the floor.
            limit=args.get("limit"),
        )
    except UnknownDimension as bad:
        # Back to the model as an answer it can act on, not a stack trace.
        return {"error": str(bad)}

    as_figure = (lambda v: v) if aggregate == "count" else money
    shaped = [
        {"group": row["group"], "value": as_figure(row["value"]), "rows": row["rows"]}
        for row in rolled.groups
    ]
    result: dict[str, Any] = {
        "grouped_by": group_by,
        "aggregate": aggregate,
        "covers": _scope_covers(filters),
        "groups": shaped,
        "group_count": rolled.total_groups,
        "truncated": rolled.omitted_groups > 0,
        "omitted_groups": rolled.omitted_groups,
    }
    if rolled.total is not None:
        result["total"] = as_figure(rolled.total)
        result["omitted_value"] = as_figure(rolled.omitted_value)
    return with_notes(
        result,
        *notes,
        *grouped_notes(
            values=[row["value"] for row in rolled.groups],
            total_groups=rolled.total_groups,
            omitted_value=rolled.omitted_value,
            order=order,
            aggregate=aggregate,
            max_groups=MAX_GROUPS,
        ),
    )


def _number(value: Any) -> float | None:
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


async def _resolve_category(ctx: ToolContext, name: str):
    """Name to id, through the matcher the receipt path already uses, then by
    word, as a person names an envelope in conversation."""
    from igab.services.category_matching import match_by_words, match_category

    pairs = await ctx.categories.get_all_with_group_names(ctx.budget_id)
    candidates = [(cat.name, group) for cat, group in pairs]
    index = match_category(name, candidates)
    if index is None:
        # Named as a person says it, by group and a word ("jane's fun"):
        # taken when only one envelope fits.
        hits = match_by_words(name, candidates)
        index = hits[0] if len(hits) == 1 else None
    return pairs[index][0].id if index is not None else None


async def payee_analysis(ctx: ToolContext, args: dict) -> dict:
    start = _date(args, "start_date", ctx.today.replace(day=1))
    end = _date(args, "end_date", ctx.today)
    report = await ctx.reports.payee_analysis(ctx.budget_id, start, end, limit=25)
    shaped = [
        {
            "payee": r["payee_name"],
            "total": money(r["total"]),
            "count": r["count"],
            "recurring": r["is_recurring"],
        }
        for r in report["payees"]
    ]
    # A ranked top-N, not a page, so `clip` would report "25 rows, not
    # truncated". The total spans every payee and so does the count, which is
    # why this one may state it.
    return ranked(
        shaped,
        measure="amount spent, net of refunds",
        total_amount=report["total"],
        total_rows=report["payee_count"],
    )


async def large_transactions(ctx: ToolContext, args: dict) -> dict:
    start = _date(args, "start_date", ctx.today.replace(day=1))
    end = _date(args, "end_date", ctx.today)
    rows = await ctx.reports.large_transactions(ctx.budget_id, start, end, limit=25)
    shaped = [
        {
            "date": r["date"].isoformat() if isinstance(r["date"], date) else str(r["date"]),
            "payee": r["payee_name"],
            "amount": money(r["amount"]),
            "category": r["category_name"],
        }
        for r in rows
    ]
    return ranked(shaped, measure="size")


async def guide_checkup(ctx: ToolContext, args: dict) -> dict:
    """The app's own health review.

    `stamp` stays at its default False: stamping writes "when did you last run
    your checkup", and a question the user asked the chat is not them running
    their health report.
    """
    data = await ctx.guide.checkup(ctx.budget_id, today=ctx.today)
    if not data.get("enabled", False):
        # Off means off. Reporting empty findings as "nothing wrong" would
        # invent a clean bill of health nobody issued.
        return {
            "enabled": False,
            "note": (
                "The financial checkup is switched off in this budget, so there "
                "is nothing to report. Do not treat this as a clean bill of health."
            ),
        }
    return summarize_if_large(
        {
            "enabled": True,
            "as_of": str(data.get("as_of")),
            "metrics": [
                {
                    "label": m.get("label"),
                    "value": money(m.get("value")),
                    "target": money(m.get("target")),
                    "detail": m.get("detail"),
                }
                for m in data.get("metrics", [])
            ],
            "findings": [
                {"title": f.get("title"), "detail": f.get("detail"), "kind": f.get("kind")}
                for f in data.get("findings", [])
            ],
        },
        keep=("enabled", "as_of", "findings"),
        max_chars=ctx.result_max_chars,
    )


async def get_debt_status(ctx: ToolContext, args: dict) -> dict:
    """Every debt, what it costs, and when it ends.

    Wraps the Liabilities report rather than reading balances itself: payoff
    dates come out of the amortization schedule, and a second arithmetic for
    them would be a second answer to "when am I free of this".

    `terms_complete` is carried per row because a payoff date without terms
    is not a shorter answer, it is a different one — an imported loan arrives
    with no rate at all, and saying nothing beats inventing a date.
    """
    report = await ctx.liabilities.liabilities_report(ctx.budget_id, as_of=ctx.today)
    rows = [
        {
            "name": item["name"],
            "type": item["liability_type"],
            "balance": money(item["current_balance"]),
            "interest_rate": float(item["interest_rate"]) if item["interest_rate"] else None,
            # The report's one verdict: at the pace paid when there is one,
            # else at the minimum. This read the pace's date alone, so a debt
            # with a month of history had no payoff date here while the
            # report beside it gave the minimum's.
            "payoff_date": item["payoff_date"].isoformat() if item["payoff_date"] else None,
            "payoff_basis": item["payoff_basis"],
            "interest_remaining": (
                money(item["total_interest_remaining"])
                if item["total_interest_remaining"] is not None
                else None
            ),
            "never_pays_off": item["never_pays_off"],
            "terms_complete": item["terms_complete"],
        }
        for item in report.get("items", [])
    ]
    result: dict[str, Any] = {
        "debts": rows,
        "total_balance": money(report.get("total_balance", 0)),
    }
    missing = [str(r["name"]) for r in rows if not r["terms_complete"]]
    if missing:
        # The model must not read a null payoff date as "no debt" or fill the
        # gap itself; naming the rows is what stops both.
        result["note"] = (
            f"No terms set for {', '.join(missing)}, so they have no payoff date "
            f"or interest figure. Everything else here is unaffected."
        )
    return result


def _iso(value: Any) -> Any:
    """A date as a string, and anything already a string untouched."""
    return value.isoformat() if hasattr(value, "isoformat") else value


async def get_net_worth(ctx: ToolContext, args: dict) -> dict:
    """Assets minus debts, at each of the last months' ends, and the change
    over them like-for-like (`ReportService.net_worth`).

    The change is the one to answer "is it going up" with: the drawn one
    counts accounts being linked and values first entered as growth. A month
    where that happened carries `started_tracking`, so the model can say why
    a line jumped. This read `assets` and `liabilities` keys no point has,
    and answered $0 for both.
    """
    months = _months(args, 12)
    report = await ctx.reports.net_worth(ctx.budget_id, months, ctx.today)
    points = [
        {
            "month": _iso(point["date"]),
            "assets": money(point["total_assets"]),
            "liabilities": money(point["total_liabilities"]),
            "net_worth": money(point["net_worth"]),
            **({"started_tracking": money(point["entered"])} if point["entered"] else {}),
        }
        for point in report["points"]
    ]
    change = report["like_for_like_change"]
    return summarize_if_large(
        {
            "months": points,
            "latest": points[-1] if points else None,
            "change_like_for_like": money(change) if change is not None else None,
            "change_as_drawn": money(report["change"]),
        },
        keep=("latest", "change_like_for_like"),
        max_chars=ctx.result_max_chars,
    )


async def list_scheduled(ctx: ToolContext, args: dict) -> dict:
    """What is due next, soonest first.

    `next_occurrence_date` is stored on the row, so this is a read rather
    than a second implementation of the recurrence rules in domain/schedule.
    """
    try:
        within = max(1, min(365, int(args.get("days_ahead", 30))))
    except (TypeError, ValueError):
        within = 30
    horizon = ctx.today + timedelta(days=within)

    rows = await ctx.scheduled.get_all(ctx.budget_id)
    payee_names = {p.id: p.name for p in await ctx.payees.get_all(ctx.budget_id)}
    category_names = {
        cat.id: cat.name for cat, _ in await ctx.categories.get_all_with_group_names(ctx.budget_id)
    }
    account_rows = await ctx.accounts.get_all(ctx.budget_id, include_closed=True)
    accounts = {a.id: a.name for a in account_rows}

    due = sorted(
        (r for r in rows if r.next_occurrence_date <= horizon),
        key=lambda r: r.next_occurrence_date,
    )
    shaped = [
        {
            "date": r.next_occurrence_date.isoformat(),
            "payee": payee_names.get(r.payee_id),
            "amount": money(r.amount),
            "account": accounts.get(r.account_id),
            "category": category_names.get(r.category_id),
            "frequency": r.frequency,
        }
        for r in due
    ]
    total = sum((r.amount for r in due), Decimal(0))
    return clip(shaped, total_rows=len(shaped), total_amount=total)


async def cash_projection(ctx: ToolContext, args: dict) -> dict:
    """Where the balance goes next, and whether it crosses zero.

    The two crossing dates are the whole point of the tool and are served
    first class rather than left for a model to find by scanning the points:
    "will I run out" is the question, and a null answer means no, not unknown.
    `goes_negative_date` is the median path's; `p10_negative_date` the day
    about 1 path in 10 is below zero — the report's softer warning, so the
    assistant can say "unlikely, but possible" where the chart does.

    `if_income_stopped` is the other half of "will I run out": the runway rule
    (`domain.runway`) at every spending × money choice the page offers, so "how
    long could we last without a paycheck" is answered by the same figure the
    Overview's Runway card shows — never by a division the model does itself.

    From the user's today, like the chart they see. Events carry `payee`;
    this read `payee_name`, which no event has, so every upcoming bill was
    named null.
    """
    try:
        horizon = max(7, min(365, int(args.get("horizon_days", 90))))
    except (TypeError, ValueError):
        horizon = 90
    report = await ctx.reports.cash_projection(ctx.budget_id, horizon, today=ctx.today)
    goes_negative = report["goes_negative_date"]
    p10_negative = report["p10_negative_date"]
    stopped = report["if_income_stopped"]
    return summarize_if_large(
        {
            "horizon_days": horizon,
            "start_balance": money(report["start_balance"]),
            "goes_negative_date": _iso(goes_negative) if goes_negative else None,
            "p10_negative_date": _iso(p10_negative) if p10_negative else None,
            # The runway, at every choice the page offers: how long the money
            # lasts if income stopped, card debt already taken out.
            "if_income_stopped": [
                {
                    "spending": option["spending"],
                    "money": option["money"],
                    "monthly_spending": money(option["monthly_spending"]),
                    "money_after_card_debt": money(option["money_total"]),
                    "months": money(option["months"]),
                    "runs_out_on": _iso(option["runs_out_on"]) if option["runs_out_on"] else None,
                }
                for option in stopped["options"]
            ],
            "if_income_stopped_default": {
                "spending": stopped["default_spending"],
                "money": stopped["default_money"],
            },
            "upcoming": [
                {
                    "date": _iso(event["date"]),
                    "payee": event["payee"],
                    "amount": money(event["amount"]),
                }
                for event in report["events"]
            ],
        },
        keep=("goes_negative_date", "p10_negative_date", "start_balance", "horizon_days"),
        max_chars=ctx.result_max_chars,
    )


async def burn_rate(ctx: ToolContext, args: dict) -> dict:
    """Spending pace per month: the trailing 30 days against the 60 before
    them, per 30 days — as of the user's today, like the chart they see."""
    months = _months(args, 12)
    rows = await ctx.reports.burn_rate(ctx.budget_id, months, today=ctx.today)
    points = [
        {
            "month": _iso(row["date"]),
            "rolling_30": money(row["rolling_30"]),
            "prior_60": money(row["prior_60"]),
        }
        for row in rows
    ]
    return summarize_if_large(
        {"months": points, "latest": points[-1] if points else None},
        keep=("latest",),
        max_chars=ctx.result_max_chars,
    )


async def spending_anomalies(ctx: ToolContext, args: dict) -> dict:
    """Category-months well off their own baseline, worst first.

    The threshold and the baseline rule belong to `report_stats.anomaly_scan`
    and are not re-decided here — a tool with its own idea of "unusual" would
    disagree with the report the user can open beside it.
    """
    months = _months(args, 12)
    report = await ctx.reports.anomalies_report(ctx.budget_id, months, today=ctx.today)
    rows = [
        {
            "category": row["category_name"],
            "month": _iso(row["month"]),
            "spent": money(row["actual"]),
            "usual": money(row["baseline_mean"]),
            "usual_range": [money(row["usual_low"]), money(row["usual_high"])],
            "direction": row["direction"],
            "month_still_running": row["partial_month"],
        }
        for row in report.get("anomalies", [])
    ]
    return clip(rows, total_rows=len(rows))
