"""The few budget facts the chat is given before it looks anything up.

Without this the model learns Ready to Assign, or that anything is overspent,
only if it thinks to call `get_budget_month` — so "can I afford this?" was
answered without knowing the budget was already short.

Pure: it takes the grid `tools.handlers.month_grid` built and cuts it down.
That grid is the one the `get_budget_month` lookup serves, so a figure quoted
from the snapshot and the same figure looked up a moment later cannot differ.

Deliberately small. It rides on every message, and every token here is one the
conversation cannot use; trends and the full grid stay behind a lookup.
"""

import json
from datetime import date
from typing import Any

from igab.ai.people import owns

#: How many of the asker's own envelopes are listed, for the same reason.
OWN_SHOWN = 20

#: How many overspent envelopes are named. The rest are counted, not dropped
#: silently: a cut list read as complete is how an answer comes out wrong.
OVERSPENT_SHOWN = 10

#: The month's own figures: what the snapshot carries, and what the
#: `get_budget_month` lookup keeps when the grid is too large to send. One
#: list, so a cut-down lookup and the snapshot name the same totals.
MONTH_TOTALS = (
    "month",
    "ready_to_assign",
    "total_assigned",
    "total_activity",
    "total_overspent",
    "overspent_count",
)


def budget_snapshot(grid: dict[str, Any], *, asker: str | None = None) -> dict[str, Any]:
    """The month's totals, its overspent envelopes worst first, and — when the
    asker is known — the envelopes that are their own, in grid order."""
    rows = [
        {"category": row["category"], "group": group["group"], "available": row["available"]}
        for group in grid.get("groups", [])
        for row in group["categories"]
    ]
    flagged = {
        (group["group"], row["category"])
        for group in grid.get("groups", [])
        for row in group["categories"]
        if row.get("overspent")
    }
    overspent = [row for row in rows if (row["group"], row["category"]) in flagged]
    overspent.sort(key=lambda row: (row["available"], row["category"]))
    snapshot: dict[str, Any] = {key: grid[key] for key in MONTH_TOTALS}
    snapshot["overspent"] = overspent[:OVERSPENT_SHOWN]
    if len(overspent) > OVERSPENT_SHOWN:
        snapshot["overspent_not_listed"] = len(overspent) - OVERSPENT_SHOWN
    if asker:
        own = [row for row in rows if owns(asker, row["category"], row["group"])]
        snapshot["asker"] = asker
        snapshot["own_envelopes"] = own[:OWN_SHOWN]
        if len(own) > OWN_SHOWN:
            snapshot["own_envelopes_not_listed"] = len(own) - OWN_SHOWN
    return snapshot


#: The snapshot's totals that are amounts of money. The rest of
#: `MONTH_TOTALS` — the month, a count — are not something an answer can
#: quote as a figure.
_MONEY_TOTALS = ("ready_to_assign", "total_assigned", "total_activity", "total_overspent")


def snapshot_figures(snapshot: dict[str, Any]) -> list[float]:
    """The amounts of money in a snapshot: what an answer may quote from it.

    This, not the snapshot itself, is what the answer's figures are checked
    against. The check reads every number it is handed, strings included, so
    the whole snapshot let "2026-12-01" vouch for an invented $12 and $1, an
    overspent count of 3 vouch for $3, and "Car Insurance – $1,416/12" vouch
    for a balance nobody looked up.
    """
    rows = [*snapshot.get("overspent", []), *snapshot.get("own_envelopes", [])]
    amounts = [snapshot[key] for key in _MONEY_TOTALS] + [row["available"] for row in rows]
    return [float(a) for a in amounts if isinstance(a, int | float) and not isinstance(a, bool)]


def render_snapshot(snapshot: dict[str, Any]) -> str:
    """The snapshot as the paragraph appended to the system prompt.

    The figures go in as the same JSON a lookup returns, so the model reads
    one vocabulary and no second money formatter exists to disagree with the
    app's. The sentences around it say what it may be used for, here rather
    than in the editable prompt, so a household that has rewritten that prompt
    still gets the rule.
    """
    # Named in words as well: given only "2026-12-01", answers said "Ready to
    # Assign for 2026-12-01", which reads as one day's figure.
    month = date.fromisoformat(snapshot["month"]).strftime("%B %Y")
    lines = [
        f"Budget snapshot for {month}, the current month, read from the budget just now:",
        json.dumps(snapshot, ensure_ascii=False),
        "You may state these figures without looking them up again; name the "
        "month when you do. Anything not in the snapshot, and any other month, "
        "still needs a lookup.",
    ]
    if "own_envelopes" in snapshot:
        who = snapshot["asker"]
        lines.append(
            f"own_envelopes is every envelope that is {who}'s own, already "
            f'worked out. When {who} says "my envelopes" or "my own money", it '
            "means exactly that list and nothing else; an empty list means "
            f"{who} has none of their own. Every envelope not in it is shared "
            "by the household or belongs to someone else."
        )
    if snapshot.get("own_envelopes_not_listed"):
        lines.append(
            "own_envelopes was cut short; the rest are found by the same "
            f"rule, {snapshot['asker']}'s name in the envelope's or group's name."
        )
    if snapshot.get("overspent_not_listed"):
        lines.append(
            "Only the most overspent envelopes are listed. get_budget_month has all of them."
        )
    return "\n".join(lines)
