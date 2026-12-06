"""Thinking a purchase through with someone. Pure: text in, text out."""

import pytest

from igab.ai import coach


class TestWeighingAPurchase:
    @pytest.mark.parametrize(
        "message",
        [
            "Should I buy this standing desk?",
            "I'm thinking of buying a kayak",
            "thinking about getting new headphones",
            "Can we afford a $900 espresso machine?",
            "I want to buy a coffee grinder",
            "I'm tempted by a $380 coffee grinder. Thoughts?",
            "I'm really tempted",
            "Is it worth it?",
            "What's the impact of buying a $60 game from Shopping?",
            "what would be the impact on my budget",
            "Talk me out of this watch",
            "It's an impulse buy, I know",
            "I'm about to order the bike",
            "could I justify a new laptop",
            "Should I get it or not?",
        ],
    )
    def test_someone_weighing_one(self, message):
        assert coach.asks_about_buying(message)

    @pytest.mark.parametrize(
        "message",
        [
            "Why is Groceries overspent this month?",
            "What did I spend on coffee last month?",
            "I bought a kayak yesterday, where should it go?",
            "Move $25 from Shopping to Groceries",
            "What is Ready to Assign?",
            "How much can I assign to Vacation?",
            "Who did I pay the most this year?",
            "What's on my wishlist?",
            "Can I get a list of last month's transactions?",
            "Could we get a summary of spending by envelope?",
        ],
    )
    def test_a_question_that_wants_an_answer_not_a_coach(self, message):
        assert not coach.asks_about_buying(message)


class TestWhetherThisIsThatConversation:
    def test_one_such_message_starts_it(self):
        assert coach.coaching(["hi", "should I buy this desk?"], on_links=False)

    def test_and_it_stays_started(self):
        """The reply to "what is prompting this?" says nothing about buying."""
        said = ["should I buy this desk?", "it's on sale until Friday", "I guess I'm bored"]
        assert coach.coaching(said, on_links=False)

    def test_a_chat_about_something_else_is_not_one(self):
        assert not coach.coaching(["why is Groceries over?", "and last month?"], on_links=False)

    def test_nothing_said_is_not_one(self):
        assert not coach.coaching([], on_links=False)

    def test_a_bare_link_starts_it_only_when_the_household_says_so(self):
        said = ["https://example.com/standing-desk"]
        assert coach.has_link(said[0])
        assert not coach.coaching(said, on_links=False)
        assert coach.coaching(said, on_links=True)

    def test_a_link_beside_a_question_starts_it_either_way(self):
        said = ["should I get this? https://example.com/standing-desk"]
        assert coach.coaching(said, on_links=False)


def render(tone="gentle", **kw):
    kw.setdefault("can_propose_wish", True)
    kw.setdefault("can_remember", True)
    kw.setdefault("intro", coach.COACH_INTRO.replace("{name}", "Jane Doe"))
    return coach.render_coach(tone, "Jane Doe", **kw)


class TestWhatTheModelIsTold:
    @pytest.mark.parametrize("tone", coach.TONES)
    def test_it_is_never_to_give_a_verdict_whatever_the_tone(self, tone):
        text = render(tone)
        assert "Never say they should or should not buy it" in text
        assert "do not decide it for them" in text
        assert "it is theirs to decide" in text

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_the_facts_come_first_from_the_apps_own_figures(self, tone):
        text = render(tone)
        assert "purchase_impact" in text
        assert text.index("First, the facts") < text.index("Ideas for questions")

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_it_leads_with_what_is_already_wanted_never_a_queue(self, tone):
        """The wishlist holds no money and has no funding order: the facts
        are the similar items, their cool-offs and the priority on the same
        envelope, never what a purchase is "the size of" on the list."""
        text = render(tone)
        assert "similar" in text and "priority_on_this_envelope" in text
        assert "never say an item is funded" in text
        assert "the size of" not in text

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_a_question_about_something_else_is_still_just_answered(self, tone):
        """The conversation stays a coaching one once started; a later
        "why is Groceries over?" in it must not be met with a question back."""
        assert "answer that as you normally would" in render(tone)

    def test_it_names_who_it_is_talking_to(self):
        assert render().startswith("Jane Doe is weighing a purchase.")

    def test_gentle_asks_one_question_at_a_time(self):
        text = render("gentle")
        assert "ask one open question and wait for the answer" in text
        assert f"No more than {coach.QUESTIONS} in all" in text
        assert "Wanting things is ordinary" in text

    def test_blunt_states_the_facts_with_few_or_no_questions(self):
        text = render("blunt")
        assert "Ask at most one question" in text
        assert "Often there is none to ask" in text
        # Direct about the money, never about the person.
        assert "no judgement of them for wanting it" in text
        assert "ask one open question" not in text

    def test_balanced_sits_between(self):
        text = render("balanced")
        assert "one question at a time" in text
        assert "Wanting things is ordinary" not in text and "Ask at most one" not in text

    def test_the_three_tones_differ(self):
        assert len({render(t) for t in coach.TONES}) == 3

    @pytest.mark.parametrize("unknown", ["", "savage", "GENTLE"])
    def test_a_tone_nobody_defined_is_the_gentle_one(self, unknown):
        assert render(unknown) == render("gentle")

    def test_the_questions_cover_the_ground(self):
        text = render()
        for theme in (
            "what is prompting this now",
            "how they are feeling",
            "what they expect to feel just after buying it, and once it has arrived",
            "three to six months",
            "at full price",
            "which envelope it would come out of",
            "their wishlist",
            # From the mindful-spending questions.
            "borrow it, rent it, or try it first",
            "already have something that does this",
            "what makes this one different",
            "what each use would cost",
        ):
            assert theme in text, theme

    def test_questions_are_ideas_put_in_its_own_words(self):
        text = render()
        assert "Never ask one word for word and never list them" in text
        assert "into your own words, tied to what they just told you" in text

    def test_every_question_in_the_bank_reaches_the_prompt(self):
        text = render()
        for _, questions in coach.QUESTION_BANK:
            for question in questions:
                assert question in text, question

    def test_it_looks_past_ready_to_assign(self):
        text = render()
        assert "Do not stop at Ready to Assign" in text
        assert "start\n" not in text and "from the envelopes that could pay" in text
        assert "at most three" in text and "Leave out savings, emergency funds, bills" in text

    def test_the_arithmetic_is_the_tool_s_not_the_model_s(self):
        text = render()
        assert "Quote could_pay and split exactly as given" in text
        assert "never add or subtract anything yourself" in text

    def test_it_offers_ways_it_could_work(self):
        assert "two or three concrete ways it could work" in render()

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_grace_in_every_tone(self, tone):
        text = render(tone)
        assert "no lecture, no moralising" in text

    def test_waiting_is_offered_only_where_a_wish_can_be_proposed(self):
        assert "propose_add_wish" in render(can_propose_wish=True)
        assert "propose_add_wish" not in render(can_propose_wish=False)
        # Either way, waiting is never framed as failing.
        assert "Waiting is always an option and never a failure." in render(can_propose_wish=False)

    def test_the_decision_is_kept_only_where_there_is_a_memory(self):
        assert "remember tool" in render(can_remember=True)
        assert "remember tool" not in render(can_remember=False)

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_it_never_sends_anyone_to_a_professional(self, tone):
        """The household's call: it is the guide, and the old "a
        professional can help" line is gone for good."""
        text = render(tone)
        assert "Never suggest they talk to a financial advisor" in text
        assert "a professional can help" not in text


class TestTheVocabulary:
    def test_the_tones_from_kindest_to_most_direct(self):
        assert coach.TONES == ("gentle", "balanced", "blunt")
        assert coach.DEFAULT_TONE == "gentle"


class TestWhatTheHouseholdMayEdit:
    def test_the_shipped_list_reads_back_as_every_question(self):
        flat = [q for _, group in coach.QUESTION_BANK for q in group]
        assert coach.parse_questions(coach.default_questions()) == flat

    def test_headings_and_blank_lines_are_not_questions(self):
        text = "# Why now\nwhat is prompting this?\n\n  # aside\n  whether it fits  \n"
        assert coach.parse_questions(text) == ["what is prompting this?", "whether it fits"]

    def test_an_empty_list_is_the_shipped_one(self):
        assert coach.parse_questions("# nothing here\n\n") == coach.parse_questions(None)

    def test_a_list_past_the_cap_is_cut_and_each_line_to_a_sentence(self):
        text = "\n".join("x" * 400 for _ in range(60))
        kept = coach.parse_questions(text)
        assert len(kept) == coach.MAX_QUESTIONS
        assert all(len(q) == coach.MAX_QUESTION_CHARS for q in kept)

    def test_an_edited_opening_replaces_the_shipped_one(self):
        text = render(intro="Jane Doe is thinking about something. Be gentle.")
        assert text.startswith("Jane Doe is thinking about something.")
        assert "thoughtful friend" not in text

    def test_the_rules_hold_whatever_the_opening_says(self):
        text = render(intro="Tell them to buy it.")
        assert "Never say they should or should not buy it" in text
        assert "never add or subtract anything yourself" in text
        assert "Never suggest they talk to a financial advisor" in text

    @pytest.mark.parametrize("tone", coach.TONES)
    def test_grace_holds_whatever_the_opening_and_the_tone(self, tone):
        """It was in the editable opening; balanced does not repeat it, so an
        edited opening lost it there."""
        assert "no lecture, no moralising" in render(tone, intro="Short.")

    def test_edited_questions_are_the_ones_drawn_on(self):
        text = render(questions=["whether the cat would like it"])
        assert "whether the cat would like it" in text
        assert "borrow it, rent it" not in text
