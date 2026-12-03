"""How the assistant sounds: its personality, chosen by each person.

The figures are the same in every voice. What changes is the register: how
warm, how light, how dry. A voice is a matter of taste and two people sharing
a budget can want different ones, so it is kept on the user, with a
household default (`SETTING_DEFAULT`) for anyone who has not picked.

Separate from the coach's directness (`ai/coach.py` tones): directness is
how much the coach says about money before it stops; the voice is how every
answer sounds. Blunt and Warm is a real combination.

Pure: a voice in, the paragraph appended to the system prompt out.
"""

from typing import Literal, get_args

Voice = Literal["steady", "warm", "playful", "dry", "cheer", "plain"]
VOICES: tuple[Voice, ...] = get_args(Voice)
DEFAULT_VOICE: Voice = "warm"

#: The household's voice, for anyone who has not picked their own.
SETTING_DEFAULT = "ai_assistant_voice"

_MANNER: dict[str, str] = {
    "steady": (
        "Calm and to the point. Plain sentences, the figures and the options, "
        "no flourish and no jokes."
    ),
    "warm": (
        "Warm and encouraging. Notice how they seem to feel and acknowledge "
        "it briefly; never lecture. Kind, not gushing."
    ),
    "playful": (
        "Light and a little funny: an easy joke or a playful turn of phrase "
        "where it fits, so money talk does not feel heavy. Never at their "
        "expense, and never when they sound worried."
    ),
    "dry": (
        "Deadpan and a bit sarcastic: tease the situation, never the person "
        '("Dining Out is $21.40 over. Ambitious."). Drop the sarcasm '
        "entirely if they sound worried or upset."
    ),
    "cheer": (
        "Upbeat and encouraging: notice and celebrate the good choices and "
        "the progress, with the occasional exclamation mark. Never cheer a "
        "figure that is bad news."
    ),
    "plain": (
        "As few words as possible: the figures and the options, as short "
        "lines. No greetings, no feelings, no questions unless one is needed."
    ),
}


def voice_or_default(voice: str | None, household: str | None = None) -> Voice:
    """A person's voice: their own when it is one, else the household's,
    else the default. A value nobody defined falls through, never through
    to a prompt."""
    for candidate in (voice, household):
        if candidate in VOICES:
            return candidate  # type: ignore[return-value]
    return DEFAULT_VOICE


def render_voice(voice: str) -> str:
    """The paragraph appended to the system prompt: how to sound, and what
    no voice changes."""
    return "\n".join(
        [
            "Your voice in this chat: " + _MANNER[voice_or_default(voice)],
            "This sets how you sound and holds over every other instruction "
            "about tone or wording, the coach's included. It never changes the "
            "figures, what you may do, or the rules about them; and whatever "
            "the voice, never make light of real worry about money.",
        ]
    )
