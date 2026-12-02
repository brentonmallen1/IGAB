"""Which messages the model is sent. Pure, so every case is stated outright."""

import pytest

from igab.ai.context_window import CHARS_PER_TOKEN
from igab.ai.history import (
    HISTORY_SHARE,
    Turn,
    as_messages,
    estimate_tokens,
    fill,
    history_budget,
    nearly_full,
    plan_history,
    plan_turn,
    tokens_after_summary,
)


def turn(seq: int, tokens: int, role: str = "user") -> Turn:
    """A message that costs exactly ``tokens`` by the estimate."""
    return Turn(seq=seq, role=role, content="x" * ((tokens - 4) * CHARS_PER_TOKEN))


def seqs(turns: list[Turn]) -> list[int]:
    return [t.seq for t in turns]


class TestEstimate:
    def test_a_message_costs_its_text_plus_framing(self):
        assert estimate_tokens("x" * 300) == 300 // CHARS_PER_TOKEN + 4

    def test_an_empty_message_still_costs_something(self):
        assert estimate_tokens("") == 4

    def test_the_helper_above_is_exact(self):
        assert estimate_tokens(turn(1, 100).content) == 100


class TestBudget:
    def test_it_is_a_share_of_the_window(self):
        assert history_budget(32_768) == int(32_768 * HISTORY_SHARE)

    def test_the_floor_window_still_leaves_room(self):
        assert history_budget(4_096) > 1_000


class TestPlan:
    def test_everything_fits(self):
        turns = [turn(1, 100), turn(2, 100), turn(3, 100)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=1_000)
        assert seqs(plan.keep) == [1, 2, 3]
        assert plan.overflow == []

    def test_the_oldest_overflow_and_order_is_kept(self):
        turns = [turn(i, 100) for i in range(1, 7)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=350)
        assert seqs(plan.keep) == [4, 5, 6]
        assert seqs(plan.overflow) == [1, 2, 3]

    def test_exactly_at_the_budget_fits(self):
        turns = [turn(1, 100), turn(2, 100)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=200)
        assert seqs(plan.keep) == [1, 2]

    def test_one_token_over_does_not(self):
        turns = [turn(1, 101), turn(2, 100)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=200)
        assert seqs(plan.keep) == [2]
        assert seqs(plan.overflow) == [1]

    def test_the_question_being_asked_is_always_sent(self):
        """One enormous message is still the thing to answer; it can never be
        the part that is summarised away."""
        turns = [turn(1, 50), turn(2, 5_000)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=100)
        assert seqs(plan.keep) == [2]
        assert seqs(plan.overflow) == [1]

    def test_a_big_old_message_stops_the_walk_rather_than_being_skipped(self):
        """Skipping it and keeping older, smaller ones would send a
        conversation with a hole in the middle."""
        turns = [turn(1, 10), turn(2, 900), turn(3, 10)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=100)
        assert seqs(plan.keep) == [3]
        assert seqs(plan.overflow) == [1, 2]

    def test_what_is_already_summarised_is_in_neither_list(self):
        turns = [turn(i, 100) for i in range(1, 7)]
        plan = plan_history(turns, summarised_through=2, budget_tokens=250)
        assert seqs(plan.keep) == [5, 6]
        assert seqs(plan.overflow) == [3, 4]

    def test_nothing_left_to_summarise(self):
        turns = [turn(1, 100), turn(2, 100)]
        plan = plan_history(turns, summarised_through=2, budget_tokens=1_000)
        assert plan.keep == [] and plan.overflow == []

    def test_no_messages_at_all(self):
        plan = plan_history([], summarised_through=None, budget_tokens=1_000)
        assert plan.keep == [] and plan.overflow == []

    def test_a_requested_summary_keeps_only_the_last_exchange(self):
        turns = [turn(i, 10) for i in range(1, 7)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=0, keep_at_least=2)
        assert seqs(plan.keep) == [5, 6]
        assert seqs(plan.overflow) == [1, 2, 3, 4]

    def test_a_requested_summary_of_a_two_message_chat_has_nothing_to_do(self):
        turns = [turn(1, 10), turn(2, 10)]
        plan = plan_history(turns, summarised_through=None, budget_tokens=0, keep_at_least=2)
        assert plan.overflow == []

    def test_a_zero_budget_still_sends_the_newest(self):
        plan = plan_history([turn(1, 10)], summarised_through=None, budget_tokens=0)
        assert seqs(plan.keep) == [1]


class TestAsMessages:
    def test_the_summary_leads_as_a_system_message(self):
        out = as_messages([Turn(3, "user", "and now?")], "Groceries was $84.20 over.")
        assert out[0]["role"] == "system"
        assert "Groceries was $84.20 over." in out[0]["content"]
        assert out[1] == {"role": "user", "content": "and now?"}

    def test_no_summary_means_no_extra_message(self):
        assert as_messages([Turn(1, "user", "hi")], None) == [{"role": "user", "content": "hi"}]
        assert as_messages([Turn(1, "user", "hi")], "") == [{"role": "user", "content": "hi"}]


class TestFill:
    @pytest.mark.parametrize(
        ("tokens", "window", "expected"),
        [
            (0, 32_768, None),
            (None, 32_768, None),
            (1_000, None, None),
            (1_000, 0, None),
            (8_192, 32_768, 0.25),
            (32_768, 32_768, 1.0),
        ],
    )
    def test_it_is_tokens_over_window(self, tokens, window, expected):
        assert fill(tokens, window) == expected

    def test_a_reading_past_the_window_is_full_not_more(self):
        assert fill(40_000, 32_768) == 1.0


class TestTokensAfterSummary:
    def test_it_swaps_what_was_removed_for_the_summary(self):
        removed = [turn(1, 400), turn(2, 600)]
        summary = "x" * (96 * CHARS_PER_TOKEN)  # 100 tokens with framing
        assert tokens_after_summary(5_000, removed, summary) == 5_000 - 1_000 + 100

    def test_it_never_goes_below_empty(self):
        assert tokens_after_summary(100, [turn(1, 5_000)], "") == 0

    def test_an_unmeasured_chat_stays_unmeasured(self):
        assert tokens_after_summary(None, [turn(1, 100)], "s") is None


class TestNearlyFull:
    @pytest.mark.parametrize(
        ("tokens", "expected"),
        [(799, False), (800, True), (1_000, True), (5_000, True), (None, False), (0, False)],
    )
    def test_it_is_the_reading_at_or_past_four_fifths(self, tokens, expected):
        assert nearly_full(tokens, 1_000) is expected

    def test_an_unmeasured_window_is_not_full(self):
        assert nearly_full(900, None) is False


class TestThePlanForATurn:
    """Summarising has two triggers. The panel's notice promises the second."""

    WINDOW = 10_000  # 4,000 tokens of history fit

    def _chat(self) -> list[Turn]:
        return [turn(i, 100, "user" if i % 2 else "assistant") for i in range(1, 7)]

    def test_a_chat_with_room_is_sent_whole(self):
        plan = plan_turn(
            self._chat(),
            summarised_through=None,
            window=self.WINDOW,
            context_tokens=3_000,
            context_window=self.WINDOW,
        )
        assert seqs(plan.keep) == [1, 2, 3, 4, 5, 6] and plan.overflow == []

    def test_an_unmeasured_chat_goes_by_the_estimate_alone(self):
        plan = plan_turn(
            self._chat(),
            summarised_through=None,
            window=self.WINDOW,
            context_tokens=None,
            context_window=None,
        )
        assert plan.overflow == []

    def test_a_chat_measured_nearly_full_keeps_only_the_last_exchange(self):
        """Six short messages fit the estimate with room to spare. The model's
        own count says the window is nearly gone — it went on lookups — and
        that is the reading the person is shown."""
        plan = plan_turn(
            self._chat(),
            summarised_through=None,
            window=self.WINDOW,
            context_tokens=8_000,
            context_window=self.WINDOW,
        )
        assert seqs(plan.keep) == [5, 6]
        assert seqs(plan.overflow) == [1, 2, 3, 4]

    def test_one_token_short_of_nearly_full_does_not(self):
        plan = plan_turn(
            self._chat(),
            summarised_through=None,
            window=self.WINDOW,
            context_tokens=7_999,
            context_window=self.WINDOW,
        )
        assert plan.overflow == []

    def test_a_nearly_full_chat_already_summarised_has_nothing_more_to_fold(self):
        """Or every message in a small window would pay for a summary call."""
        plan = plan_turn(
            self._chat(),
            summarised_through=4,
            window=self.WINDOW,
            context_tokens=9_000,
            context_window=self.WINDOW,
        )
        assert seqs(plan.keep) == [5, 6] and plan.overflow == []

    def test_the_estimate_still_triggers_when_the_measure_does_not(self):
        big = [turn(1, 3_000), turn(2, 3_000, "assistant"), turn(3, 100)]
        plan = plan_turn(
            big,
            summarised_through=None,
            window=self.WINDOW,
            context_tokens=1_000,
            context_window=self.WINDOW,
        )
        assert seqs(plan.overflow) == [1]
