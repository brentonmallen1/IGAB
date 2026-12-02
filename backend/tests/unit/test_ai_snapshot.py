"""The budget facts the chat is given up front.

Pure: the grid goes in as a dict, the way `tools.handlers.month_grid` builds
it. That the grid itself matches the app is `test_ai_tool_handlers.py`'s job.
"""

import json

from igab.ai.snapshot import OVERSPENT_SHOWN, budget_snapshot, render_snapshot


def _grid(**rows: float) -> dict:
    """A month whose Everyday group holds the named envelopes at these balances."""
    return {
        "month": "2026-09-01",
        "ready_to_assign": 310.0,
        "total_assigned": 2400.0,
        "total_activity": -1875.5,
        "total_overspent": 65.0,
        "overspent_count": sum(1 for v in rows.values() if v < 0),
        "note": "…",
        "groups": [
            {
                "group": "Everyday",
                "categories": [
                    {
                        "category": name,
                        "assigned": 100.0,
                        "activity": -100.0 + available,
                        "available": available,
                        **({"overspent": True} if available < 0 else {}),
                    }
                    for name, available in rows.items()
                ],
            }
        ],
    }


class TestWhatIsKept:
    def test_the_totals_are_carried_as_the_grid_states_them(self):
        snapshot = budget_snapshot(_grid(Groceries=20.0))
        assert snapshot["month"] == "2026-09-01"
        assert snapshot["ready_to_assign"] == 310.0
        assert snapshot["total_assigned"] == 2400.0
        assert snapshot["total_activity"] == -1875.5
        assert snapshot["total_overspent"] == 65.0

    def test_only_overspent_envelopes_are_named(self):
        snapshot = budget_snapshot(_grid(Groceries=20.0, Dining=-45.0, Fuel=0.0))
        assert snapshot["overspent"] == [
            {"category": "Dining", "group": "Everyday", "available": -45.0}
        ]

    def test_the_worst_comes_first(self):
        snapshot = budget_snapshot(_grid(Dining=-20.0, Fuel=-45.0, Gifts=-5.0))
        assert [row["category"] for row in snapshot["overspent"]] == ["Fuel", "Dining", "Gifts"]

    def test_nothing_overspent_is_an_empty_list_not_a_missing_one(self):
        """An absent key reads as "not told"; an empty list says there is none."""
        snapshot = budget_snapshot(_grid(Groceries=20.0))
        assert snapshot["overspent"] == []
        assert snapshot["overspent_count"] == 0
        assert "overspent_not_listed" not in snapshot

    def test_the_grid_itself_is_left_out(self):
        """It rides on every message; the full grid is what a lookup is for."""
        assert "groups" not in budget_snapshot(_grid(Groceries=20.0))


class TestALongListIsCutAndSaysSo:
    def _many(self) -> dict:
        return _grid(**{f"Envelope {i:02d}": -float(i + 1) for i in range(OVERSPENT_SHOWN + 3)})

    def test_the_cut_keeps_the_most_overspent(self):
        snapshot = budget_snapshot(self._many())
        assert len(snapshot["overspent"]) == OVERSPENT_SHOWN
        assert snapshot["overspent"][0]["available"] == -float(OVERSPENT_SHOWN + 3)

    def test_what_was_left_out_is_counted(self):
        snapshot = budget_snapshot(self._many())
        assert snapshot["overspent_not_listed"] == 3
        # The count is still the true one, not the length of the cut list.
        assert snapshot["overspent_count"] == OVERSPENT_SHOWN + 3

    def test_the_prompt_says_where_the_rest_are(self):
        assert "get_budget_month" in render_snapshot(budget_snapshot(self._many()))
        assert "get_budget_month" not in render_snapshot(budget_snapshot(_grid(Dining=-45.0)))


class TestHowItIsWorded:
    def test_the_figures_are_the_json_a_lookup_would_return(self):
        snapshot = budget_snapshot(_grid(Dining=-45.0))
        text = render_snapshot(snapshot)
        assert json.loads(text.splitlines()[1]) == snapshot

    def test_the_month_is_named_in_words(self):
        """Given only the ISO date, answers said "for 2026-09-01"."""
        text = render_snapshot(budget_snapshot(_grid(Dining=-45.0)))
        assert text.splitlines()[0].startswith("Budget snapshot for September 2026,")

    def test_it_says_what_the_figures_may_be_used_for(self):
        text = render_snapshot(budget_snapshot(_grid(Dining=-45.0)))
        assert "without looking them up" in text
        assert "any other month" in text
