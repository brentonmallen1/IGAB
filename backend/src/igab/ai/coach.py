"""Thinking a purchase through with someone, instead of answering it for them.

"Should I buy this?" has no answer the assistant is entitled to give. What it
can do is what a good friend with the budget open would: say what is true —
what the envelope has, what is already on the wishlist like it, what they
decided the last time — and then ask the questions that let the person hear their own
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

from igab.ai import web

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


def asks_about_buying(message: str) -> bool:
    """Whether a message is someone weighing a purchase.

    Phrases, not a classifier: "should I buy", "thinking of getting", "can we
    afford", "is it worth it", "what's the impact", "talk me out of".
    Deliberately does not fire on a report of something already bought, or on
    a question about past spending — those want an answer, not a coach.
    """
    return bool(_ASKS.search(message))


def has_link(message: str) -> bool:
    return bool(web.links_in([message]))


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

#: What the coach may ask, as ideas to draw on, grouped by what each gets at.
#: Several come from the questions mindful-spending guides suggest (borrowing
#: it instead, something similar already owned, the hours of work it costs,
#: cost per use). Never asked as written: the coach picks the one that fits
#: and says it in its own words.
QUESTION_BANK: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "why now",
        (
            "what is prompting this now, today, rather than last month or next",
            "how they are feeling at the moment, apart from the thing itself",
            "the real reason they want it, and whether it would do that",
            "whether it solves a problem they have actually run into",
        ),
    ),
    (
        "alternatives",
        (
            "whether they could borrow it, rent it, or try it first",
            "whether they already have something that does this",
            "what makes this one different from what they have",
            "whether they would be just as happy without it",
        ),
    ),
    (
        "afterwards",
        (
            "what they expect to feel just after buying it, and once it has arrived",
            "whether they see themselves still using it in three to six months",
            "where it would live once it is home",
            "how often they would use it, and so what each use would cost",
        ),
    ),
    (
        "the money",
        (
            "if it is on sale, whether they would want it at full price: a "
            "saving only saves anything on something they would have bought anyway",
            "which envelope it would come out of, and what that envelope was for",
            "what it would leave toward a priority waiting on the same envelope, "
            "or toward their next goal",
            "whether it is good quality for the price",
            "whether waiting two weeks would change how they feel about it",
        ),
    ),
)


#: The coach's opening, editable in System → AI → Financial coach as the
#: prompt ``ai_prompt_coach``: how it carries itself. ``{name}`` is who is
#: asking. What keeps it honest is not here and cannot be edited away; see
#: `_RULES` and the rest of `render_coach`.
COACH_INTRO = (
    "{name} is weighing a purchase. Think it through with them the way a "
    "thoughtful friend with the budget open would: warm, curious, "
    "respectful, never preachy; do not decide it for them.\n"
    "Once you have given the facts, offer two or three concrete ways it could "
    "work, each "
    "with its figures: from an envelope that fits, a split, and waiting. Say "
    "what is already on their wishlist like it, and whether those are still "
    "cooling off. If you remember them considering something like it before, "
    "say what they decided then."
)

#: Always said, whatever the opening says: no verdict, and the figures only
#: as the tool gives them.
_RULES = (
    'Wanting something is normal. Meet "can I afford this?" or "I\'m '
    'tempted" with grace: no lecture, no moralising, no judgement of '
    "them for wanting it.",
    "Never say they should or should not buy it, that it is or is not "
    "worth it, or that they can or cannot afford it. Give the figures "
    "and let them draw the line. If they ask you outright what you "
    "would do, say it is theirs to decide and offer the fact that bears "
    "on it most.",
    "First, the facts: call purchase_impact with the price, what it is "
    "(item), the shop if they said (vendor), and the envelope if they named "
    "one. Lead with what it lists under similar: each thing already on "
    "their wishlist like it, whose priority it is, and its cool-off, then "
    "together_with_similar. When priority_on_this_envelope is there, say "
    "the purchase would come out of the envelope that priority waits on, "
    "what the envelope holds, and what it would leave toward the "
    "priority's price. The wishlist holds no money: never say an item is "
    "funded, saved for or set aside. could_pay lists every "
    "envelope that could pay; choose from it. Show a small table (envelope, "
    "has, after) of at most three: their own, then the one or two whose "
    "purpose fits this kind of purchase (for headphones: electronics, "
    "shopping, fun money). Leave out savings, emergency funds, bills, "
    "groceries, fuel and anything set aside for something else, even "
    "though could_pay lists them. Quote could_pay and split exactly as "
    "given; never add or subtract anything yourself.",
    "Do not stop at Ready to Assign, and do not lead with it. It is money "
    "with no job yet and rarely where a purchase should come from: start "
    "from the envelopes that could pay, their own and any whose purpose "
    "fits this purchase.",
)

#: How many questions an edited list keeps, and how long one may be: a list
#: past this is not ideas to draw on but a script, and it rides on every
#: message of the conversation.
MAX_QUESTIONS = 40
MAX_QUESTION_CHARS = 300


def default_questions() -> str:
    """The question list as the editable text: one per line, under a
    ``#`` heading for each group."""
    return "\n\n".join(
        f"# {theme.capitalize()}\n" + "\n".join(questions) for theme, questions in QUESTION_BANK
    )


def parse_questions(text: str | None) -> list[str]:
    """The questions in the editable list: one per line, ``#`` lines and
    blank ones skipped, each cut to a sentence's length, at most
    ``MAX_QUESTIONS``. An empty list is the shipped one."""
    kept = [
        " ".join(line.split())[:MAX_QUESTION_CHARS]
        for line in (text or "").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ][:MAX_QUESTIONS]
    return kept or [q for _, group in QUESTION_BANK for q in group]


def render_coach(
    tone: str,
    name: str,
    *,
    can_propose_wish: bool,
    can_remember: bool,
    intro: str,
    questions: list[str] | None = None,
) -> str:
    """The paragraph appended to the system prompt while a purchase is being
    weighed. ``tone`` is the person's own setting; an unknown one is gentle.

    ``intro`` is the opening, filled in by the one prompt path
    (`AIService._prompt`: the household's edit, else `COACH_INTRO`), and
    ``questions`` their edited list, left out for the shipped one.
    Everything else is said whatever they hold.
    """
    manner = _MANNER.get(tone, _MANNER[DEFAULT_TONE])
    ideas = "; ".join(questions or parse_questions(None))
    lines = [
        intro.strip(),
        *_RULES,
        *manner,
        "Ideas for questions, to draw on one at a time and only when one "
        "fits what they said: " + ideas + ".",
        "Never ask one word for word and never list them: put the one that "
        "fits into your own words, tied to what they just told you.",
        "Waiting is always an option and never a failure.",
    ]
    if can_propose_wish:
        lines.append(
            "If they would like to wait, offer to put it on their wishlist so "
            "it waits like the others, with their reason, using "
            "propose_add_wish: its price, the vendor, the tags its similar "
            "items carry where they fit (tags_on_similar), and a description "
            "written from this conversation: why they want it, what was going "
            "on, and why they are waiting. Offer once; do not press."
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
        "Never suggest they talk to a financial advisor, planner, counsellor "
        "or any other professional. You are the guide here."
    )
    return "\n".join(lines)
