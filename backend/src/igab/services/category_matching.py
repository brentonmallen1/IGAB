"""Tolerant matching of AI-returned category names to real categories.

Models routinely "clean up" the names they were shown: decorations like the
"{$457}" funding reminders some users keep in category names get stripped,
and an ambiguous name may come back group-qualified ("Gifts (Household)").
Matching is tiered — exact first, then progressively more tolerant — and it
never guesses between two categories that remain ambiguous at the strictest
tier that matched anything.

The funding reminder has more than one spelling. Many YNAB budgets carry it
as a dash suffix instead of braces — "Garden – $150", "Home Repair – $100x2",
"Gifts - ~$200", "Insurance – $107/12" — and a small vision model reads that
suffix as decoration and drops it just the same. Only the brace form was
stripped, so in a budget where most names carried a suffix the model could
reach a category only by copying the reminder verbatim; "Garden" matched
nothing and the scan was filed by payee history instead.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

# "{...}" funding reminders and "*" markers are decoration, not identity.
_DECORATION_RE = re.compile(r"\{[^}]*\}")
# The dash-suffix spelling of the same reminder: a dash, then an amount-ish
# token ("$", "~", "≈"). A hyphen followed by anything else is part of the
# name — "Wi-Fi", "Back-to-school" — and stays.
_TARGET_SUFFIX_RE = re.compile(r"\s+[–—-]\s*[~$≈].*$")
# What may follow a name when the rest is decoration of a shape nobody
# anticipated: a dash, colon, bar or opening bracket. A bare space is NOT one
# — "Home" must never reach "Home Repair" by prefix.
_PREFIX_SEPARATOR_RE = re.compile(r"\s*[–—\-:|(\[{]")

Candidate = tuple[str, str | None]  # (category name, group name or None)


def normalize_category_name(name: str) -> str:
    """Matching key for a category name: decorations stripped, whitespace
    collapsed, casefolded."""
    text = _TARGET_SUFFIX_RE.sub("", _DECORATION_RE.sub(" ", name)).replace("*", " ")
    return " ".join(text.split()).casefold()


def _has_prefix(name: str, stem: str) -> bool:
    """`name` is `stem` followed by a separator and decoration."""
    if not stem:  # the model returned only decoration
        return False
    folded = " ".join(name.replace("*", " ").split()).casefold()
    return folded.startswith(stem) and _PREFIX_SEPARATOR_RE.match(folded, len(stem)) is not None


def match_category(raw: str | None, candidates: Sequence[Candidate]) -> int | None:
    """Index of the candidate a model-returned name refers to, or None.

    Tiers, strictest first; the first tier with hits decides:
    exact name → exact "name (group)" → normalized name → normalized
    "name (group)" → unique prefix. More than one hit at that tier (the same
    name in several groups, unqualified) is ambiguous — never guess.

    The prefix tier is the catch-all for decoration spelled some way the
    suffix pattern does not know ("Garden: 150/mo"): the candidate must be
    the model's text followed by a separator, not merely start with it.
    """
    if not raw or not raw.strip():
        return None
    text = " ".join(raw.split())

    def exact(value: str, target: str) -> bool:
        return value.casefold() == target.casefold()

    def normalized(value: str, target: str) -> bool:
        return normalize_category_name(value) == normalize_category_name(target)

    tiers = (
        lambda name, group: exact(text, name),
        lambda name, group: group is not None and exact(text, f"{name} ({group})"),
        lambda name, group: normalized(text, name),
        # The name is normalized BEFORE it is qualified: a dash suffix runs to
        # the end of the string, so "A – $75 (Two)" would lose its group too.
        lambda name, group: (
            group is not None
            and normalize_category_name(text)
            == f"{normalize_category_name(name)} ({' '.join(group.split()).casefold()})"
        ),
        lambda name, group: _has_prefix(name, normalize_category_name(text)),
    )
    for tier in tiers:
        hits = [i for i, (name, group) in enumerate(candidates) if tier(name, group)]
        if len(hits) == 1:
            return hits[0]
        if hits:
            return None
    return None


# Said around an envelope's name but not part of it: "my fun envelope".
_FILLER = frozenset({"a", "an", "the", "my", "our", "envelope", "category", "for"})
_WORD_RE = re.compile(r"[^\w]+")


def _words(text: str) -> list[str]:
    """The words of a name or of what someone said, for matching by word:
    decoration stripped, casefolded, a possessive's "'s" dropped."""
    folded = normalize_category_name(text).replace("’", "'")
    folded = re.sub(r"'s\b", "", folded)
    return [w for w in _WORD_RE.split(folded) if w]


def match_by_words(raw: str | None, candidates: Sequence[Candidate]) -> list[int]:
    """Every candidate that each word said names, by its group or its name.

    How a person names an envelope in conversation: "jane's fun" for Fun
    Money in the group named for her (Jane), "groc" for Groceries. Every word must
    begin a word of the envelope's group or name (a trailing "s" may be a
    possessive without its apostrophe); filler like "my" or "envelope" is
    ignored. Returns every hit, so a caller decides what more than one means.

    Not a tier of `match_category`, which also files receipts: there a model
    echoing "Home" must not reach "Home Repair". In a chat the person said
    it, and the answer names the envelope it was taken to mean.
    """
    said = [w for w in _words(raw or "") if w not in _FILLER]
    if not said:
        return []

    def names(word: str, own: list[str]) -> bool:
        stems = (word, word[:-1]) if len(word) > 2 and word.endswith("s") else (word,)
        return any(o.startswith(stem) for stem in stems for o in own)

    hits = []
    for i, (name, group) in enumerate(candidates):
        own = _words(name) + (_words(group) if group else [])
        if all(names(word, own) for word in said):
            hits.append(i)
    return hits


def canonical_label(index: int, candidates: Sequence[Candidate]) -> str:
    """The unambiguous label for a matched candidate: the real category name,
    group-qualified only when that name repeats across groups. This is what
    downstream resolution and the review UI should carry."""
    name, group = candidates[index]
    duplicated = sum(1 for n, _ in candidates if n.casefold() == name.casefold()) > 1
    return f"{name} ({group})" if duplicated and group else name
