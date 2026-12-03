"""How the assistant sounds: one voice per person, the figures the same."""

import pytest

from igab.ai import voice


class TestWhichVoice:
    def test_their_own_first(self):
        assert voice.voice_or_default("dry", "warm") == "dry"

    def test_else_the_household_s(self):
        assert voice.voice_or_default(None, "playful") == "playful"

    @pytest.mark.parametrize(("own", "household"), [(None, None), ("savage", "loud"), ("", "")])
    def test_else_the_default_and_never_a_value_nobody_defined(self, own, household):
        assert voice.voice_or_default(own, household) == voice.DEFAULT_VOICE


class TestWhatTheModelIsTold:
    def test_every_voice_says_something_different(self):
        assert len({voice.render_voice(v) for v in voice.VOICES}) == len(voice.VOICES)

    @pytest.mark.parametrize("v", voice.VOICES)
    def test_no_voice_changes_the_figures_or_mocks_worry(self, v):
        text = voice.render_voice(v)
        assert "never changes the figures" in text
        assert "never make light of real worry about money" in text

    def test_dry_teases_the_situation_never_the_person(self):
        assert "never the person" in voice.render_voice("dry")

    def test_an_unknown_voice_is_the_default(self):
        assert voice.render_voice("savage") == voice.render_voice(voice.DEFAULT_VOICE)
