"""Thinking a purchase through with someone, instead of answering it for them.

"Should I buy this?" has no answer the assistant is entitled to give. What it
can do is what a good friend with the budget open would: say what is true —
what the envelope has, what the wishlist is waiting on, what they decided the
last time — and then ask the questions that let the person hear their own
answer. The aim is an informed purchase, or them deciding for themselves not
to make one. Either is a good ending. A verdict is never one.

The questions are the ordinary ones used in helping people with impulse and
compulsive buying — what is prompting this now, what they expect to feel
afterwards and once the thing is theirs, whether it will still be in use in a
few months, what a discount is really saving, what the money would otherwise
do — asked one at a time, because a list of them is an interrogation and a
single one is a conversation. This is not treatment and does not pretend to
be: it is a pause with someone holding the figures.

Pure: text in, text out. Whether coaching is on, and how direct it is for
this person, are settings the caller reads.
"""

import re
from collections.abc import Sequence
from typing import Literal, get_args

Tone = Literal["gentle", "balanced", "blunt"]
TONES: tuple[Tone, ...] = get_args(Tone)
DEFAULT_TONE: Tone = "gentle"

SETTING_ENABLED = "ai_coach_enabled"
#: Whether a pasted link, with no question beside it, starts the coach.
SETTING_ON_LINKS = "ai_coach_on_links"

#: How many questions before it stops asking unless the person keeps going.
QUESTIONS = 4

_ASKS = re.compile(
    r"\b(?:should|shall|could|can|may)\s+(?:i|we)\s+(?:really\s+)?"
    r"(?:buy|order|afford|purchase|justify|splurge|treat)\b"
    # "Should I get it" is a purchase; "can I get a list of…" is a request.
    r"|\b(?:should|shall)\s+(?:i|we)\s+(?:really\s+)?get\b"
    r"|\b(?:thinking|considering|debating|toying)\s+(?:of|about|with)?\s*"
    r"(?:buying|getting|ordering|purchasing|upgrading|splurging)\b"
    r"|\b(?:want|wanna|would\s+like|tempted|itching|dying)\s+to\s+"
    r"(?:buy|get|order|purchase|upgrade|splurge)\b"
    r"|\b(?:i'?m|i\s+am|we'?re|we\s+are)\s+(?:so\s+|really\s+|very\s+)?tempted\b"
    r"|\btempted\s+by\b"
    r"|\bis\s+(?:it|this|that)\s+worth\s+(?:it|buying|getting|the\s+money)\b"
    r"|\b(?:impact|effect)\s+of\s+(?:buying|getting|purchasing|a\s+purchase|this\s+purchase)\b"
    r"|\bwhat(?:'s|\s+is|\s+would\s+be)\s+the\s+impact\b"
    r"|\btalk\s+me\s+out\s+of\b"
    r"|\bimpulse\s+(?:buy|purchase)\b"
    r"|\b(?:about|going)\s+to\s+(?:buy|order|purchase)\b",
    re.IGNORECASE,
)

_LINK = re.compile(r"https?://\S+", re.IGNORECASE)


def asks_about_buying(message: str) -> bool:
    """Whether a message is someone weighing a purchase.

    Phrases, not a classifier: "should I buy", "thinking of getting", "can we
    afford", "is it worth it", "what's the impact", "talk me out of".
    Deliberately does not fire on a report of something already bought, or on
    a question about past spending — those want an answer, not a coach.
    """
    return bool(_ASKS.search(message))


def has_link(message: str) -> bool:
    return bool(_LINK.search(message))


def coaching(said: Sequence[str], *, on_links: bool) -> bool:
    """Whether this conversation is one where a purchase is being weighed.

    ``said`` is the person's messages still in play, oldest first. Any one of
    them starts it, and it stays started: the reply to "what is prompting
    this?" is "it's on sale", which says nothing about buying by itself.
    """
    return any(asks_about_buying(m) or (on_links and has_link(m)) for m in said)


_MANNER: dict[str, tuple[str, ...]] = {
    "gentle": (
        "Be warm and unhurried. Wanting things is ordinary and is not a "
        "problem to be fixed; say so if they seem to be apologising for it.",
        "After the facts, ask one open question and wait for the answer "
        f"before asking another. No more than {QUESTIONS} in all unless they "
        "want to keep going.",
        "When they reach a decision, either way, reflect it back as theirs.",
    ),
    "balanced": (
        "Be plain and friendly, without padding.",
        "After the facts, ask one question at a time, the one most relevant "
        f"to what they said. No more than {QUESTIONS} in all, and fewer if "
        "the facts already answer most of it.",
    ),
    "blunt": (
        "Be direct. Lead with the figure that matters most and say it "
        'without softening: "Fun Money is already overspent; there is '
        'nothing in it to spend" is the register.',
        "Ask at most one question, and only if the facts leave something "
        "genuinely open. Often there is none to ask.",
        "Direct about the money, never about the person: no judgement of them for wanting it.",
    ),
}

_BANK = (
    "what is prompting this now, today, rather than last month or next",
    "how they are feeling at the moment, apart from the thing itself",
    "what they expect to feel just after buying it, and once it has arrived",
    "whether they see themselves still using it in three to six months",
    "if it is on sale, whether they would want it at full price — a saving "
    "only saves anything on something they would have bought anyway",
    "which envelope it would come out of, and what that envelope was for",
    "what it would push back on their wishlist",
    "whether something they already have, or could borrow, does the job",
    "what would have to be true in two weeks for this to be an easy yes",
)


def render_coach(tone: str, name: str, *, can_propose_wish: bool, can_remember: bool) -> str:
    """The paragraph appended to the system prompt while a purchase is being
    weighed. ``tone`` is the person's own setting; an unknown one is gentle."""
    manner = _MANNER.get(tone, _MANNER[DEFAULT_TONE])
    lines = [
        f"{name} is weighing a purchase. Help them think it through; do not decide it for them.",
        "Never say they should or should not buy it, that it is or is not "
        "worth it, or that they can or cannot afford it. Give the figures "
        "and let them draw the line. If they ask you outright what you "
        "would do, say it is theirs to decide and offer the fact that bears "
        "on it most.",
        "First, the facts: call purchase_impact with the price and the "
        "envelope if they named one, and list_wishes. Say what the purchase "
        "would leave, whether that overspends, and what on their wishlist it "
        "is the size of. If you remember them considering something like it "
        "before, say what they decided then.",
        *manner,
        "Questions worth asking, in whatever order fits, never as a list: "
        + "; ".join(_BANK)
        + ".",
        "Waiting is always an option and never a failure.",
    ]
    if can_propose_wish:
        lines.append(
            "If they would like to wait, offer to put it on their wishlist "
            "with a cooling-off period and their reason, using "
            "propose_add_wish. Offer once; do not press."
        )
    if can_remember:
        lines.append(
            "When they have decided, keep what they decided with the remember "
            "tool (kind=item), in their words."
        )
    lines.append(
        "If their latest message is about something else — a question about "
        "the budget, a request to move money — answer that as you normally "
        "would and leave the purchase alone until they return to it."
    )
    lines.append(
        "If they describe buying they feel unable to control, or real "
        "distress about money, say plainly and kindly that this is something "
        "a professional can help with, and do not try to be one."
    )
    return "\n".join(lines)
