"""Who the chat is told it is talking to. Pure: names and text in, text out."""

import pytest

from igab.ai.history import Turn, as_messages
from igab.ai.people import mentioned, owns, person_name, render_people
from igab.ai.summarise import build_prompt


class TestWhatToCallSomeone:
    def test_the_display_name_when_there_is_one(self):
        assert person_name("Jane Doe", "jane@example.com") == "Jane Doe"

    @pytest.mark.parametrize("blank", [None, "", "   "])
    def test_otherwise_the_email_before_the_at(self, blank):
        """Never the whole address: it goes into a prompt and beside a message."""
        assert person_name(blank, "jane@example.com") == "jane"

    @pytest.mark.parametrize(
        ("display_name", "email"),
        [("Jane Doe", "jane@example.com"), (None, "jane@example.com"), (None, "j.doe@x.test")],
    )
    def test_it_differs_from_the_account_label_only_by_the_domain(self, display_name, email):
        """The change history and the Users panel label an account by display
        name, else the whole email. This is that label, or a prefix of it —
        never some third thing."""
        account_label = display_name or email
        name = person_name(display_name, email)
        assert name == account_label or account_label.startswith(name + "@")

    def test_a_padded_name_is_trimmed(self):
        assert person_name("  Jane  ", "jane@example.com") == "Jane"


class TestWhoAMessageMentions:
    NAMES = ["Sam Rivera", "Al"]

    def test_a_first_name_is_enough(self):
        assert mentioned("can Sam afford the bike?", self.NAMES) == ["Sam Rivera"]

    def test_the_full_name_too(self):
        assert mentioned("ask sam rivera", self.NAMES) == ["Sam Rivera"]

    def test_case_does_not_matter(self):
        assert mentioned("what about SAM", self.NAMES) == ["Sam Rivera"]

    def test_a_possessive_counts(self):
        assert mentioned("how is Sam's fun money?", self.NAMES) == ["Sam Rivera"]

    def test_a_name_inside_another_word_does_not(self):
        """ "Al" is not in "also", and "Sam" is not in "same"."""
        assert mentioned("also the same as last month", self.NAMES) == []

    def test_nobody_mentioned(self):
        assert mentioned("how much is Ready to Assign?", self.NAMES) == []

    def test_each_person_once_however_often_named(self):
        assert mentioned("Sam, Sam Rivera, and Al", self.NAMES) == ["Sam Rivera", "Al"]

    def test_a_name_with_punctuation_in_it_is_not_a_pattern(self):
        assert mentioned("is j.doe here", ["j.doe"]) == ["j.doe"]
        assert mentioned("is jxdoe here", ["j.doe"]) == []


class TestWhoseEnvelope:
    def test_their_name_in_the_envelope(self):
        assert owns("Jane Doe", "Jane's Hobbies", "Everyday")

    def test_their_name_in_the_group(self):
        assert owns("Sam Rivera", "Fun Money", "Sam")

    def test_neither_is_not_theirs(self):
        assert not owns("Jane Doe", "Groceries", "Everyday")
        assert not owns("Jane Doe", "Fun Money", "Sam")

    def test_a_name_inside_another_word_is_not_a_match(self):
        assert not owns("Al", "Also Savings", "Goals")
        assert not owns("Sam", "Same-day Delivery", "Everyday")


class TestTheParagraph:
    def test_it_says_who_i_is(self):
        text = render_people("Jane Doe", [])
        assert "The person asking is Jane Doe." in text
        assert '"my" mean Jane Doe' in text

    def test_envelopes_are_matched_on_the_first_name(self):
        assert 'only the ones with "Jane" in the' in render_people("Jane Doe", [])

    def test_a_group_named_for_someone_makes_its_envelopes_theirs(self):
        """A household may keep one group per person and leave the envelopes
        inside it unnamed."""
        assert "or in the name of the group it sits in" in render_people("Jane Doe", [])

    def test_everything_else_is_said_not_to_be_theirs(self):
        """Asked for "my envelopes", a small model listed the whole budget,
        another person's group included."""
        text = render_people("Jane Doe", [])
        assert "Every other envelope is not Jane Doe's own." in text
        assert "carries another person's name it is that person's" in text

    def test_an_unnamed_envelope_is_nobodys_to_guess(self):
        assert "do not guess an owner" in render_people("Jane Doe", [])

    def test_nobody_else_is_named_unless_given(self):
        text = render_people("Jane Doe", [])
        assert "Also in this household" not in text

    def test_the_others_are_named_when_given(self):
        text = render_people("Jane Doe", ["Sam Rivera", "Al"])
        assert "Also in this household: Sam Rivera, Al." in text

    def test_it_explains_the_labels_only_when_there_are_some(self):
        assert "More than one person" not in render_people("Jane Doe", ["Sam Rivera"])
        assert "More than one person" in render_people("Jane Doe", ["Sam Rivera"], labelled=True)


class TestWhoSaidWhat:
    """One label, written in one place, read by the history and the summary."""

    def test_a_named_question_leads_with_its_writer(self):
        out = as_messages([Turn(1, "user", "can I afford it?", speaker="Sam Rivera")], None)
        assert out == [{"role": "user", "content": "Sam Rivera: can I afford it?"}]

    def test_an_unnamed_one_is_sent_as_written(self):
        out = as_messages([Turn(1, "user", "can I afford it?")], None)
        assert out == [{"role": "user", "content": "can I afford it?"}]

    def test_the_summary_is_given_the_names(self):
        prompt = build_prompt(
            [
                Turn(1, "user", "I want a bike.", speaker="Sam Rivera"),
                Turn(2, "assistant", "Fun Money has $40.00."),
                Turn(3, "user", "And me?", speaker="Jane Doe"),
            ],
            None,
        )
        assert "Sam Rivera: I want a bike." in prompt
        assert "Jane Doe: And me?" in prompt
        assert "Assistant: Fun Money has $40.00." in prompt
        # Not "Person: Sam Rivera: …", which reads as Sam being quoted.
        assert "Person:" not in prompt

    def test_the_summary_of_a_one_person_chat_is_unchanged(self):
        prompt = build_prompt([Turn(1, "user", "I want a bike.")], None)
        assert "Person: I want a bike." in prompt

    def test_the_summary_is_asked_to_keep_who_said_what(self):
        assert "who asked or said each thing" in build_prompt([Turn(1, "user", "hi")], None)
