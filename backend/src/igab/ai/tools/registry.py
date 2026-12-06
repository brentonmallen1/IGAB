"""What the chat may look up, and how each lookup is declared.

**Every tool is a thin adapter over a service this app already has.** None of
them writes SQL. That is not a style preference: the money rules here are
subtle — carryover, credit-card set-asides, `is_assignable`, posted-vs-pending,
split legs — and a second implementation of any of them will drift and make the
chat contradict the grid two inches to its left. `AIService.spending_insights`
already demonstrated the failure, hand-rolling a query that silently dropped
every split transaction.

`tests/unit/test_ai_tools.py` enforces it by reading this package's source and
failing on `select(`, `session.execute` or a models import.

Two constraints on the schemas, both from what small local models actually do:

- **Flat and scalar.** 7-8B models fill string/number/enum reliably and
  arrays-of-objects unreliably.
- **No UUID arguments, ever.** A model asked for a category id will invent one.
  Tools take names and resolve them through the matcher the receipt path
  already uses.

`budget_id` is never a parameter. It comes from the request, so the model
cannot name a budget it should not see.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from igab.ai import memory as memory_rules
from igab.ai.tools import (
    action_handlers,
    handlers,
    memory_handlers,
    web_handlers,
    wish_handlers,
)
from igab.ai.tools.context import ToolContext
from igab.domain.drains import TBA_LABEL

# The vocabularies, imported so the schemas a model reads ARE the keys the
# query accepts. This is not the SQL this package is forbidden to write —
# it is two dicts of names — and importing them is what stops the enum here
# drifting from the dimensions txn_query can actually group by.
from igab.repositories.txn_query import AGGREGATES, DEFAULT_GROUPS, GROUPABLE, MAX_GROUPS


@dataclass(frozen=True)
class ToolSpec:
    """One thing the chat can look up."""

    name: str
    description: str
    #: JSON Schema for the arguments, sent verbatim as Ollama's
    #: `tools[].function.parameters`.
    parameters: dict
    handler: Callable[[ToolContext, dict], Awaitable[dict]]
    #: The service method this delegates to, recorded on every call so the
    #: transparency view can show it went through the shared implementation.
    delegates_to: str = ""
    #: Rough cost, for the description a user reads. "slow" tools say so.
    slow: bool = False
    required: tuple[str, ...] = field(default_factory=tuple)


def _obj(properties: dict, required: tuple[str, ...] = ()) -> dict:
    schema: dict[str, Any] = {"type": "object", "properties": properties}
    if required:
        schema["required"] = list(required)
    return schema


_MONTHS = {
    "type": "integer",
    "description": "How many months back to look. Clamped to the data available.",
}
_START = {"type": "string", "description": "Start date, YYYY-MM-DD."}
_END = {"type": "string", "description": "End date, YYYY-MM-DD."}

_ROW_ORDER = {
    "type": "string",
    "enum": list(handlers.ROW_ORDERS),
    "description": "Sort rows by date (default) or by size, largest first.",
}

#: The filter vocabulary, shared by the listing and the rollup so a model
#: does not have to learn two of them — and so a filter added to one cannot
#: quietly be missing from the other. Flat and scalar throughout: small
#: models fill enums and strings reliably and arrays of objects badly.
_FILTERS: dict[str, dict] = {
    "search": {"type": "string", "description": "Text in payee or memo."},
    "category_name": {"type": "string", "description": "Exact-ish envelope name."},
    "account_name": {
        "type": "string",
        "description": (
            "Exact-ish account name. Naming one shows every row on it, tracking "
            "accounts included; without one, only on-budget accounts count."
        ),
    },
    "payee_name": {"type": "string", "description": "Exact-ish payee name."},
    "start_date": _START,
    "end_date": _END,
    "amount_min": {"type": "number"},
    "amount_max": {"type": "number"},
    "direction": {
        "type": "string",
        "enum": ["inflow", "outflow"],
        "description": "Money in or money out. Omit for both.",
    },
    "cleared": {
        "type": "string",
        "enum": list(handlers.CLEARED_STATES),
        "description": "Only rows in this state.",
    },
    "unreconciled": {
        "type": "boolean",
        "description": "Everything a reconcile has yet to sign off.",
    },
    "uncategorized": {
        "type": "boolean",
        "description": "Only rows still needing an envelope.",
    },
    "is_transfer": {
        "type": "boolean",
        "description": (
            "True for transfers only, false to exclude them. Omit it and "
            "transfers between the user's own accounts are left out."
        ),
    },
}


TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="get_budget_month",
        description=(
            "The budget grid for one month: every envelope with what was assigned, "
            "what was spent, what is available, and whether money can be moved into "
            "it. Use this for anything about a specific month's envelopes."
        ),
        parameters=_obj(
            {"month": {"type": "string", "description": "Any date in the month, YYYY-MM-DD."}}
        ),
        handler=handlers.get_budget_month,
        delegates_to="BudgetService.get_budget_summary + CategoryRepository.get_all",
    ),
    ToolSpec(
        name="list_categories",
        description="Every envelope and the group it sits in. Cheap; use it to find exact names.",
        parameters=_obj({}),
        handler=handlers.list_categories,
        delegates_to="CategoryRepository.get_all_with_group_names",
    ),
    ToolSpec(
        name="list_accounts",
        description="Every account, its type, and its current balance.",
        parameters=_obj({}),
        handler=handlers.list_accounts,
        delegates_to="AccountRepository.get_all",
    ),
    ToolSpec(
        name="get_data_range",
        description=(
            "How far back this budget's data goes. Call this first when the user "
            "asks about a long period, so you do not claim months that do not exist."
        ),
        parameters=_obj({}),
        handler=handlers.get_data_range,
        delegates_to="ReportService.available_range",
    ),
    ToolSpec(
        name="spending_by_category",
        description=(
            "Total spent per envelope between two dates, largest first, net of "
            "refunds, with uncategorized spending as its own line — the Spending "
            "report's figures. Use this to answer 'where did my money go', 'what "
            "did I spend on' or 'my biggest expenses'. By default this "
            "covers day-to-day spending only; set include_savings to also count "
            "money moved to savings and debt payments."
        ),
        parameters=_obj(
            {
                "start_date": _START,
                "end_date": _END,
                "include_savings": {
                    "type": "boolean",
                    "description": "Include savings contributions and debt payments.",
                },
            },
            ("start_date", "end_date"),
        ),
        handler=handlers.spending_by_category,
        delegates_to="ReportService.spending_by_category",
        required=("start_date", "end_date"),
    ),
    ToolSpec(
        name="budget_vs_actual",
        description=(
            "What each envelope had, spent and had left — the Plan vs Spent report's "
            "Total column. Reads whole months: the range is widened to the 1st of its "
            "first month through the end of its last (never past today), and "
            "start_date/end_date in the result are the dates read. Carryover counts: "
            "funded is what the envelope carried in plus assigned and money moved in, "
            "less money moved out; left is the budget page's Available at the end; "
            "overspent is what Ready to Assign covered when the envelope went negative. "
            "An envelope spending a balance it was funded with earlier is not overspent. "
            "Use this for 'am I over budget' questions."
        ),
        parameters=_obj({"start_date": _START, "end_date": _END}, ("start_date", "end_date")),
        handler=handlers.budget_vs_actual,
        delegates_to="ReportService.budget_vs_actual",
        required=("start_date", "end_date"),
    ),
    ToolSpec(
        name="income_vs_expense",
        description=(
            "Income, expenses, savings and debt payments per month. 'savings' is saved: "
            "money moved into savings ('savings_moved') plus the balance held in Savings "
            "envelopes that count while money is in the budget ('savings_held'). "
            "'debt_principal' is debt payments: what was paid into tracked debts, kept "
            "apart from 'savings'. 'net' is how much the budget accounts grew (cash, "
            "less card debt): it subtracts only the moved part of savings."
        ),
        parameters=_obj({"months": _MONTHS}),
        handler=handlers.income_vs_expense,
        delegates_to="ReportService.income_vs_expense",
    ),
    ToolSpec(
        name="savings_rate",
        description=(
            "What share of income was kept, per month and overall. Saved = money moved into "
            "savings ('savings_moved') plus what Savings envelopes that count while money is in "
            "the budget came to hold "
            "('savings_held'); the rate divides that total by income. Debt payments are "
            "not in it. Saving that never passes through the budget — a paycheck split "
            "straight to savings, a 401(k) deferral — is invisible to it."
        ),
        parameters=_obj({"months": _MONTHS}),
        handler=handlers.savings_rate,
        delegates_to="ReportService.savings_rate",
    ),
    ToolSpec(
        name="search_transactions",
        description=(
            "Find transactions. Every filter is optional; combine them. Returns a "
            "capped page of rows plus the true count and total across the whole match. "
            f"By default it covers {handlers.DEFAULT_SCOPE}. {handlers.WIDEN_SCOPE}"
        ),
        parameters=_obj({**_FILTERS, "order": _ROW_ORDER}),
        handler=handlers.search_transactions,
        delegates_to="TransactionRepository.list_for_budget",
    ),
    ToolSpec(
        name="query_transactions",
        description=(
            "Totals over transactions, grouped. For 'where did my money go', "
            "'what did I spend on' or 'biggest expenses by envelope', use "
            "spending_by_category instead. Use this for slices the purpose-built "
            "tools cannot do: by month, by day of week, per payee, per account, or "
            "under custom filters — and rather than search_transactions when the "
            "question is about an amount rather than which rows. Every filter "
            "search_transactions takes applies here too, so 'average grocery spend "
            "by month, card only' is one call. Totals are exact over the whole "
            f"match, not the page. By default it covers {handlers.DEFAULT_SCOPE}. "
            f"{handlers.WIDEN_SCOPE}"
        ),
        parameters=_obj(
            {
                **_FILTERS,
                "group_by": {
                    "type": "string",
                    "enum": sorted(GROUPABLE),
                    "description": "What to total by. Defaults to category.",
                },
                "aggregate": {
                    "type": "string",
                    "enum": sorted(AGGREGATES),
                    "description": (
                        "sum totals the amounts, count counts rows, avg is the "
                        "mean row. Defaults to sum."
                    ),
                },
                "order": {
                    "type": "string",
                    "enum": list(handlers.GROUP_ORDERS),
                    "description": (
                        "value: largest total first, by size whatever its sign "
                        "(the default); group: by name; rows: most rows first."
                    ),
                },
                "limit": {
                    "type": "integer",
                    "description": (
                        f"How many groups to return, 1-{MAX_GROUPS}. Defaults to {DEFAULT_GROUPS}."
                    ),
                },
            }
        ),
        handler=handlers.query_transactions,
        delegates_to="TransactionRepository.grouped_totals",
    ),
    ToolSpec(
        name="payee_analysis",
        description="Who was paid the most between two dates, with counts and trends.",
        parameters=_obj({"start_date": _START, "end_date": _END}, ("start_date", "end_date")),
        handler=handlers.payee_analysis,
        delegates_to="ReportService.payee_analysis",
        required=("start_date", "end_date"),
    ),
    ToolSpec(
        name="large_transactions",
        description="The biggest transactions between two dates.",
        parameters=_obj({"start_date": _START, "end_date": _END}, ("start_date", "end_date")),
        handler=handlers.large_transactions,
        delegates_to="ReportService.large_transactions",
        required=("start_date", "end_date"),
    ),
    ToolSpec(
        name="get_debt_status",
        description=(
            "Every debt: balance, rate, payoff date, and interest still to pay. "
            "Use this for anything about loans, cards as debt, or being debt-free. "
            "A debt with no terms set has no payoff date, and the reply says which."
        ),
        parameters=_obj({}),
        handler=handlers.get_debt_status,
        delegates_to="LiabilityService.liabilities_report",
    ),
    ToolSpec(
        name="get_net_worth",
        description=(
            "Assets minus debts at each of the last months' ends. Use this for "
            "net worth and what it is made of; answer whether it is going up "
            "from change_like_for_like, which leaves out accounts being linked "
            "and values first entered (a month's started_tracking)."
        ),
        parameters=_obj({"months": _MONTHS}),
        handler=handlers.get_net_worth,
        delegates_to="ReportService.net_worth",
    ),
    ToolSpec(
        name="list_scheduled",
        description=(
            "Scheduled transactions coming up, soonest first, with what they come "
            "to. Use this for 'what is due', 'what is coming out this week', or "
            "anything about committed money that has not been paid yet."
        ),
        parameters=_obj(
            {
                "days_ahead": {
                    "type": "integer",
                    "description": "How far ahead to look, 1-365. Defaults to 30.",
                }
            }
        ),
        handler=handlers.list_scheduled,
        delegates_to="ScheduledTransactionRepository.get_all",
    ),
    ToolSpec(
        name="cash_projection",
        description=(
            "Where the cash balance is heading if things carry on — recent "
            "cash in and out, paychecks included, replayed on top of scheduled "
            "bills — with the date the median path would go negative and the "
            "date about 1 path in 10 would; and the runway if income stopped "
            "(months, and the date the money runs out, card debt taken out) for "
            "each spending basis (all, cost of living, essentials) and money "
            "(checking, + emergency fund, + savings accounts that hold cash — "
            "never retirement or brokerage). Use this for 'will I "
            "make it to payday', 'can I afford this', 'how long could we last "
            "without a paycheck', and anything about running out."
        ),
        parameters=_obj(
            {
                "horizon_days": {
                    "type": "integer",
                    "description": "How far ahead to project, 7-365. Defaults to 90.",
                }
            }
        ),
        handler=handlers.cash_projection,
        delegates_to="ReportService.cash_projection",
    ),
    ToolSpec(
        name="burn_rate",
        description=(
            "How fast money is going out, per month: net spending over the "
            "trailing 30 days, and over the 60 days before them per 30 days. "
            "Use this for 'am I spending more than I used to'."
        ),
        parameters=_obj({"months": _MONTHS}),
        handler=handlers.burn_rate,
        delegates_to="ReportService.burn_rate",
    ),
    ToolSpec(
        name="spending_anomalies",
        description=(
            "Envelopes whose spending in a month sits well off their own "
            "baseline, worst first. Use this for 'anything unusual', not for "
            "ordinary totals."
        ),
        parameters=_obj({"months": _MONTHS}),
        handler=handlers.spending_anomalies,
        delegates_to="ReportService.anomalies_report",
        slow=True,
    ),
    ToolSpec(
        name="guide_checkup",
        description=(
            "The app's own financial health review: every metric against its target "
            "and the findings that fired. Prefer this over judging someone's finances "
            "yourself — it is what the rest of the app tells them, and disagreeing "
            "with it is worse than saying nothing. Slow; call it at most once."
        ),
        parameters=_obj({}),
        handler=handlers.guide_checkup,
        delegates_to="GuideService.checkup",
        slow=True,
    ),
    ToolSpec(
        name="list_wishes",
        description=(
            "The wishlist: things the household wants to buy, each with its price "
            "now, vendor, tags, whose it is, whether it is its owner's priority, "
            "the envelope it would come out of (named only; the wishlist holds no "
            "money), its cool-off, and why they chose to wait. Also the tags on "
            "their list. Use it before answering anything about a purchase they "
            "are considering."
        ),
        parameters=_obj(
            {
                "status": {
                    "type": "string",
                    "enum": list(wish_handlers.WISH_STATUSES),
                    "description": "wanted (default), bought, or let_go.",
                },
                "search": {"type": "string", "description": "Text in the wish's name."},
            }
        ),
        handler=wish_handlers.list_wishes,
        delegates_to="WishlistService.overview",
    ),
    ToolSpec(
        name="purchase_impact",
        description=(
            "What a purchase would sit beside: the things already on the wishlist "
            "like it (a close name, or the same vendor) with how many are still "
            "cooling off and what they come to together with it; the priority "
            "that waits on the same envelope and what the purchase would leave "
            "toward it; and the envelope's balance after it (or Ready to Assign, "
            "if none is named or implied), with the envelopes that could pay "
            "(could_pay: the asker's own first) and a worked split. Use it when "
            "someone is tempted, or asks what a purchase would do. Figures only; "
            "never advice, and never that they can afford it."
        ),
        parameters=_obj(
            {
                "amount": {"type": "number", "description": "The price, more than zero."},
                "item": {
                    "type": "string",
                    "description": 'What it is, briefly ("camping stove"), to find similar items.',
                },
                "vendor": {
                    "type": "string",
                    "description": "The shop or brand, if they said, to find items from it.",
                },
                "envelope": {
                    "type": "string",
                    "description": (
                        "The envelope it would come out of, as the person named it: "
                        'the exact name, or their own words for it ("jane\'s fun" '
                        "finds Fun Money in Jane's group when only one fits; "
                        "envelope_understood_as then says which). Omit to use the "
                        "envelope a similar item names, or Ready to Assign."
                    ),
                },
            },
            ("amount",),
        ),
        handler=wish_handlers.purchase_impact,
        delegates_to="WishlistService.overview, BudgetService.get_budget_summary",
        required=("amount",),
    ),
)

BY_NAME: dict[str, ToolSpec] = {t.name: t for t in TOOLS}


# ── changes ──────────────────────────────────────────────────────────────────
#
# Kept out of TOOLS on purpose. TOOLS is what the MCP endpoint lists and what
# every chat is given; these are offered only to a chat turn whose household
# has switched the kind on (`ai/actions.py`), and they do nothing without the
# `ActionService` that turn carries. A proposal is not a write: see
# `action_handlers` for what each one actually does.

_ENVELOPE = {
    "type": "string",
    "description": (
        "The envelope's exact name, as a lookup returned it. If two groups "
        "have an envelope of that name, write 'Group / Envelope'."
    ),
}
_ENVELOPE_OR_RTA = {
    "type": "string",
    "description": _ENVELOPE["description"] + f' Or "{TBA_LABEL}".',
}
_AMOUNT = {"type": "number", "description": "Dollars and cents, more than zero."}
_ACTION_MONTH = {
    "type": "string",
    "description": "The month, YYYY-MM. Omit for the current month.",
}

ACTION_TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="propose_move_money",
        description=(
            "Propose moving money between two envelopes, or between an envelope "
            "and Ready to Assign. Use it only when the person asks for the move. "
            "The person must confirm before anything changes."
        ),
        parameters=_obj(
            {
                "from_envelope": _ENVELOPE_OR_RTA,
                "to_envelope": _ENVELOPE_OR_RTA,
                "amount": _AMOUNT,
                "month": _ACTION_MONTH,
            },
            ("from_envelope", "to_envelope", "amount"),
        ),
        handler=action_handlers.propose_move_money,
        delegates_to="BudgetService.move_money",
        required=("from_envelope", "to_envelope", "amount"),
    ),
    ToolSpec(
        name="propose_set_assigned",
        description=(
            "Propose setting an envelope's assigned amount for a month to an "
            "exact figure. Use it only when the person asks. The person must "
            "confirm before anything changes."
        ),
        parameters=_obj(
            {
                "envelope": _ENVELOPE,
                "amount": {"type": "number", "description": "The new assigned amount. May be 0."},
                "month": _ACTION_MONTH,
            },
            ("envelope", "amount"),
        ),
        handler=action_handlers.propose_set_assigned,
        delegates_to="BudgetService.set_assignment",
        required=("envelope", "amount"),
    ),
    ToolSpec(
        name="propose_cover_overspending",
        description=(
            "Propose covering an overspent envelope: the exact amount it is over "
            "is worked out for you. Money comes from Ready to Assign unless "
            "from_envelope names another envelope. The person must confirm."
        ),
        parameters=_obj(
            {
                "envelope": _ENVELOPE,
                "from_envelope": _ENVELOPE_OR_RTA,
                "month": _ACTION_MONTH,
            },
            ("envelope",),
        ),
        handler=action_handlers.propose_cover_overspending,
        delegates_to="BudgetService.move_money",
        required=("envelope",),
    ),
)

ACTION_TOOLS += (
    ToolSpec(
        name="propose_add_wish",
        description=(
            "Propose adding something to the wishlist with a cool-off, instead of "
            "buying it now. Use it when the person decides to wait on a purchase, "
            "or asks to add something. Always write a description from the "
            "conversation. The link they pasted is attached on its own. Tags must "
            "be ones already on their list (list_wishes shows them); others are "
            "left off. The person must confirm. It never touches the budget."
        ),
        parameters=_obj(
            {
                "name": {"type": "string", "description": "What it is, briefly."},
                "price": {"type": "number", "description": "What it costs. 0 if unknown."},
                "vendor": {
                    "type": "string",
                    "description": "The shop or brand it would come from. Omit if unknown.",
                },
                "tags": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": (
                        "Names of tags already on their wishlist, such as the ones "
                        "the similar items carry. Omit for none."
                    ),
                },
                # "number", not "integer": an integer argument is coerced
                # before the handler sees it, and 14.5 would arrive as 14
                # instead of being refused.
                "cooling_days": {
                    "type": "number",
                    "description": (
                        "Whole days to wait before deciding. Omit for their usual cool-off."
                    ),
                },
                "why": {
                    "type": "string",
                    "description": "Their own reason for waiting, in their words. Omit if none.",
                },
                "description": {
                    "type": "string",
                    "description": (
                        "A few sentences for the wish's notes, written from this "
                        "conversation unless they gave you one: what it is, why they "
                        "want it, what was going on that brought it up, and why they "
                        "chose to wait. In their terms, not yours; no advice."
                    ),
                },
                "url": {
                    "type": "string",
                    "description": (
                        "The product page, if one was discussed. Omit to use the last "
                        "link they pasted in this chat."
                    ),
                },
            },
            ("name",),
        ),
        handler=action_handlers.propose_add_wish,
        delegates_to="WishlistService.create",
        required=("name",),
    ),
)

ACTIONS_BY_NAME: dict[str, ToolSpec] = {t.name: t for t in ACTION_TOOLS}


# ── memory ───────────────────────────────────────────────────────────────────
#
# Chat-only for the same reason the changes are: `remember` writes, and these
# do nothing without the `MemoryService` a chat turn carries.

MEMORY_TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="remember",
        description=(
            "Keep something the person just told you, for later conversations: a "
            "thing they are considering buying and what they decided (kind=item), "
            "or a plan of theirs that money questions will turn on (kind=fact). "
            "Only what they said themselves. They can see it and delete it."
        ),
        parameters=_obj(
            {
                "kind": {"type": "string", "enum": list(memory_rules.KINDS)},
                "text": {
                    "type": "string",
                    "description": "The thing considered, or the fact, in a few words.",
                },
                "amount": {"type": "number", "description": "For an item: its price, if said."},
                "decision": {
                    "type": "string",
                    "enum": list(memory_rules.DECISIONS),
                    "description": "For an item: what they decided about it.",
                },
                "note": {"type": "string", "description": "Their reason, in their words."},
                "url": {
                    "type": "string",
                    "description": "For an item: the link they gave for it, if they did.",
                },
            },
            ("kind", "text"),
        ),
        handler=memory_handlers.remember,
        delegates_to="MemoryService.keep",
        required=("kind", "text"),
    ),
    ToolSpec(
        name="recall_memories",
        description=(
            "Search everything the household has told you to keep. Use it when "
            "something they mention might be like a purchase they weighed before."
        ),
        parameters=_obj({"search": {"type": "string", "description": "Words to look for."}}),
        handler=memory_handlers.recall_memories,
        delegates_to="MemoryService.listing",
    ),
)

MEMORY_BY_NAME: dict[str, ToolSpec] = {t.name: t for t in MEMORY_TOOLS}


# ── the web ──────────────────────────────────────────────────────────────────
#
# Chat-only, and only on a turn that carries a `WebReader`: the one tool that
# reaches outside the budget, so the one a caller must be handed on purpose.

WEB_TOOLS: tuple[ToolSpec, ...] = (
    ToolSpec(
        name="read_link",
        description=(
            "Read the web page at a link the person pasted into this "
            "conversation: its title, what it says about itself, a price if it "
            "states one, and some of its text. Only a link they pasted; nothing "
            "else can be opened."
        ),
        parameters=_obj(
            {"url": {"type": "string", "description": "The link, exactly as they pasted it."}},
            ("url",),
        ),
        handler=web_handlers.read_link,
        delegates_to="WebReader.read",
        required=("url",),
    ),
)

WEB_BY_NAME: dict[str, ToolSpec] = {t.name: t for t in WEB_TOOLS}


def _function(spec: ToolSpec) -> dict:
    return {
        "type": "function",
        "function": {
            "name": spec.name,
            "description": spec.description,
            "parameters": spec.parameters,
        },
    }


def ollama_schema(
    actions: Sequence[str] = (), *, memory: bool = False, web: bool = False
) -> list[dict]:
    """The `tools` array for /api/chat: every lookup, the named changes, the
    memory tools when memory is on, and the link reader when there is a link
    it may read."""
    return (
        [_function(t) for t in TOOLS]
        + [_function(ACTIONS_BY_NAME[name]) for name in actions]
        + ([_function(t) for t in MEMORY_TOOLS] if memory else [])
        + ([_function(t) for t in WEB_TOOLS] if web else [])
    )
