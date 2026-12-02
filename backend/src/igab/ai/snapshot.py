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

_TOTALS = (
    "month",
    "ready_to_assign",
    "total_assigned",
    "total_activity",
    "total_overspent",
    "overspent_count",
)


def budget_snapshot(
    grid: dict[str, Any], *, shown: int = OVERSPENT_SHOWN, asker: str | None = None
) -> dict[str, Any]:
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
    snapshot: dict[str, Any] = {key: grid[key] for key in _TOTALS}
    snapshot["overspent"] = overspent[:shown]
    if len(overspent) > shown:
        snapshot["overspent_not_listed"] = len(overspent) - shown
    if asker:
        own = [row for row in rows if owns(asker, row["category"], row["group"])]
        snapshot["asker"] = asker
        snapshot["own_envelopes"] = own[:OWN_SHOWN]
        if len(own) > OWN_SHOWN:
            snapshot["own_envelopes_not_listed"] = len(own) - OWN_SHOWN
    return snapshot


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
