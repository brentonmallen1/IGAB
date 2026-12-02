"""The budget facts the chat is given up front.

Pure: the grid goes in as a dict, the way `tools.handlers.month_grid` builds
it. That the grid itself matches the app is `test_ai_tool_handlers.py`'s job.
"""

import json

import pytest

from igab.ai.grounding import check
from igab.ai.snapshot import (
    MONTH_TOTALS,
    OVERSPENT_SHOWN,
    OWN_SHOWN,
    budget_snapshot,
    render_snapshot,
    snapshot_figures,
)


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


def _household() -> dict:
    """Two groups: a shared one holding an envelope named for Jane, and one
    named for Sam whose envelopes carry no name of their own."""
    grid = _grid(Groceries=120.0, **{"Jane's Hobbies": 60.0})
    grid["groups"].append(
        {
            "group": "Sam",
            "categories": [
                {"category": "Fun Money", "assigned": 40.0, "activity": 0.0, "available": 40.0},
                {"category": "Bike Fund", "assigned": 25.0, "activity": 0.0, "available": 25.0},
            ],
        }
    )
    return grid


class TestWhichEnvelopesAreTheAskers:
    """Worked out here and handed over as a list: left to the model to match
    names itself, "my envelopes" came back as the whole budget."""

    def test_an_envelope_with_their_name_in_it(self):
        snapshot = budget_snapshot(_household(), asker="Jane Doe")
        assert snapshot["own_envelopes"] == [
            {"category": "Jane's Hobbies", "group": "Everyday", "available": 60.0}
        ]

    def test_every_envelope_in_a_group_with_their_name(self):
        snapshot = budget_snapshot(_household(), asker="Sam Rivera")
        assert [row["category"] for row in snapshot["own_envelopes"]] == ["Fun Money", "Bike Fund"]

    def test_shared_envelopes_are_nobodys_own(self):
        for asker in ("Jane Doe", "Sam Rivera"):
            own = budget_snapshot(_household(), asker=asker)["own_envelopes"]
            assert "Groceries" not in [row["category"] for row in own]

    def test_someone_with_none_gets_an_empty_list_not_a_missing_one(self):
        """Absent would read as "not told", and the model would guess."""
        assert budget_snapshot(_household(), asker="Al")["own_envelopes"] == []

    def test_without_an_asker_the_snapshot_says_nothing_about_ownership(self):
        snapshot = budget_snapshot(_household())
        assert "own_envelopes" not in snapshot and "asker" not in snapshot
        assert "own_envelopes" not in render_snapshot(snapshot)

    def test_the_prompt_says_the_list_is_the_whole_answer(self):
        text = render_snapshot(budget_snapshot(_household(), asker="Jane Doe"))
        assert "own_envelopes is every envelope that is Jane Doe's own" in text
        assert "Every envelope not in it is shared" in text

    def test_a_long_list_is_cut_and_says_so(self):
        grid = _grid(**{f"Jane {i:02d}": 1.0 for i in range(OWN_SHOWN + 2)})
        snapshot = budget_snapshot(grid, asker="Jane Doe")
        assert len(snapshot["own_envelopes"]) == OWN_SHOWN
        assert snapshot["own_envelopes_not_listed"] == 2
        assert "own_envelopes was cut short" in render_snapshot(snapshot)

    def test_overspending_is_reported_the_same_with_or_without_an_asker(self):
        grid = _grid(Dining=-45.0, Fuel=-20.0)
        assert (
            budget_snapshot(grid, asker="Jane Doe")["overspent"]
            == budget_snapshot(grid)["overspent"]
        )


class TestWhatAnAnswerMayQuote:
    """The figure check reads every number it is handed, strings included. So
    it is handed the snapshot's money and nothing else."""

    def _snapshot(self) -> dict:
        grid = _grid(Dining=-45.0, **{"Jane – $1,416/12": 83.0})
        grid["month"] = "2026-12-01"
        grid["overspent_count"] = 3
        return budget_snapshot(grid, asker="Jane Doe")

    def test_it_is_the_totals_and_every_listed_balance(self):
        assert sorted(snapshot_figures(self._snapshot())) == sorted(
            [310.0, 2400.0, -1875.5, 65.0, -45.0, 83.0]
        )

    @pytest.mark.parametrize("invented", ["$12.00", "$1.00", "$2,026.00", "$3.00", "$1,416.00"])
    def test_the_month_a_count_and_a_name_vouch_for_nothing(self, invented):
        """December is not $12, three overspent envelopes are not $3, and a
        target written into an envelope's name is not its balance."""
        report = check(f"You have {invented} left.", [snapshot_figures(self._snapshot())])
        assert report.unsupported and report.unsupported[0].text == invented

    def test_a_real_figure_from_it_is_still_sourced(self):
        report = check(
            "Ready to Assign is $310.00 and Dining is over by $45.00.",
            [snapshot_figures(self._snapshot())],
        )
        assert report.clean

    def test_every_money_total_is_one_the_snapshot_carries(self):
        snapshot = budget_snapshot(_grid(Dining=-45.0))
        assert set(MONTH_TOTALS) <= set(snapshot)
        assert len(snapshot_figures(snapshot)) == 4 + 1
