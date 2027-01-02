"""Scoring two transactions as "the same transaction".

One ladder decides it — `decide_match` — for every path that asks whether a
bank record and an existing row are one transaction: the SimpleFIN sync, the
CSV import, and a row a person types after the bank's copy is already in
(`TransactionMatchingService.match_entered`, which asks this same question
from the bank row's side).

There used to be a second scorer beside it (`try_match`: amount 40%, date
30%, payee 30%, auto at 0.90, a three-day window). It ran only when the
ladder had found nothing, over a pool that was a subset of the ladder's own —
so the only rows it could ever reach were ones the run had already queued for
review, which it would then claim a second time. Its score also filled the
same `confidence_score` column the ladder's does, so one bar on the review
screen had two meanings. It is gone; `dedup_score` is the one score.

The duplicate *scan* (`scan_for_duplicates`) keeps a formula of its own, on
purpose: it compares two rows already in the register, neither of which is
"incoming", it only ever proposes, and a missing payee there is no evidence
at all (0.0) where here it is neutral (0.5). That difference is made out
loud, at the call site, through `name_similarity`'s required `unknown`.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal

from rapidfuzz import fuzz

from igab.domain.import_identity import FILE_IMPORT_ORIGINS
from igab.domain.payee_names import names_a_transfer
from igab.domain.projected_interest import PROJECTION_ORIGIN

#: How far apart two postings may be and still look like one transaction.
#: Banks post two to five days after the date a user records.
DATE_WINDOW_DAYS = 5


def name_similarity(a: str | None, b: str | None, *, unknown: float) -> float:
    """0..1 similarity of two names, or `unknown` when either side is missing.

    The generic primitive. `unknown` is required and has no default on
    purpose: "how much does a missing name count for" is a scoring decision
    each caller has to own, and defaulting it is how two payee
    implementations came to disagree silently.

    WRatio combines ratio, partial_ratio, token_sort and token_set and takes
    the best — it is what makes a raw bank description match a cleaned payee,
    and an account's bank string match the one stored when it was linked.
    """
    if not a or not b:
        return unknown
    return fuzz.WRatio(a.lower(), b.lower()) / 100.0


def payee_similarity(a: str | None, b: str | None, *, unknown: float) -> float:
    """`name_similarity` under the name transaction matching asks for it by."""
    return name_similarity(a, b, unknown=unknown)


def best_payee_similarity(
    names: Iterable[str | None], other: str | None, *, unknown: float
) -> float:
    """The best `payee_similarity` between `other` and any of `names`.

    A row keeps several strings for the same merchant: the payee the user
    chose ("Starbucks"), the bank's own string from a pending record
    ("STARBUCKS #1234") and its description. When the bank re-identifies a
    record at posting, the posted string is usually near-identical to the
    bank's pending string even when it shares nothing with the user's payee
    — so the row is scored on whichever of its strings matches best, never
    on the user's payee alone. Non-strings and empty strings are skipped;
    with nothing to compare, the caller's `unknown` applies.
    """
    usable = [n for n in names if isinstance(n, str) and n]
    if not usable:
        return unknown
    return max(payee_similarity(n, other, unknown=unknown) for n in usable)


def date_proximity(one: date, other: date, *, window_days: int = DATE_WINDOW_DAYS) -> float:
    """1.0 on the same day, decaying linearly to 0.0 just past `window_days`."""
    delta = abs((one - other).days)
    if delta > window_days:
        return 0.0
    return 1.0 - (delta / (window_days + 1))


# ─── The dedup ladder ────────────────────────────────────────────────────────
#
# "Is this incoming bank record a row we already have?" Two callers ask it:
# the SimpleFIN sync, for every feed record, and the CSV import, for every
# file row. It lived inside the sync until the CSV import needed it. The
# import's own answer — an import-id hash over the payee string — could never
# see a cleaned payee ("Trader Joe's") and a raw bank descriptor
# ("TRADER JOE'S #552 SEATTLE WA") as one purchase, so a bank file over a
# history imported from another app came in almost entirely as new rows.

#: A combined score at or above this, within DEDUP_AUTO_DATE_MAX_DAYS, merges
#: without asking.
DEDUP_AUTO_MATCH_THRESHOLD = 0.80
#: How far to search for exact-amount candidates. Wide enough to cover
#: settlement lag: a payment the user dates when initiated can post a week+
#: later (a card payment dated the 15th, posted the 22nd).
DEDUP_DATE_WINDOW_DAYS = 10
#: Auto-matching is confined to this radius (the date-proximity score curve is
#: anchored here too). Beyond it, exact amount + similar payee is as likely a
#: recurring charge as a settlement-lagged duplicate — those candidates only
#: ever reach the review queue.
DEDUP_AUTO_DATE_MAX_DAYS = 5
#: Exact amount + a date this tight is near-certain identity regardless of
#: payee (bank descriptors rarely resemble user-renamed payees).
DEDUP_TIGHT_DATE_DAYS = 1
#: Payee-similarity margin that resolves a same-day tie between candidates.
DEDUP_TIEBREAK_MARGIN = 0.10
#: Below this, a candidate that carries the bank's OWN descriptor contradicts
#: the incoming one rather than merely differing from it, and the structural
#: shortcut (same amount, a day apart, nothing else nearby) may not take it
#: unasked: "BIGGBY COFFEE" and "HOME DEPOT" are two purchases, and merging
#: them loses one. A row a person typed is judged as before — their "Rent"
#: never resembles the bank's "CHECK 1234", and that pair is one payment.
#: The floor applies only where both sides are the bank's words. Two
#: unrelated descriptors score around 0.3 on shared punctuation and store
#: numbers alone; the same merchant under two spellings scores above 0.9.
DEDUP_STRUCTURAL_MIN_PAYEE = 0.5
#: What a missing payee counts for here. Neutral rather than zero: a bank
#: record often arrives before its payee is resolved, and scoring it zero
#: would stop it deduplicating against a row it genuinely matches. Safe
#: because 0.2 (max date) + 0.8 x 0.5 = 0.6, below the 0.80 auto threshold —
#: a payee-less pair can never auto-merge on the SCORE alone. Pinned in
#: test_matching_scores.py. The duplicate scan asks a different question and
#: answers it with 0.0, deliberately — see transaction_matching_service.
DEDUP_UNKNOWN_PAYEE_SCORE = 0.5

#: How far each matching pass may reach, in days between the incoming record
#: and the row it would claim; None is unbounded. Both callers of the ladder
#: post in these passes — see `settles_within`.
MATCH_PASS_REACH: tuple[int | None, ...] = (0, DEDUP_TIGHT_DATE_DAYS, None)


def dedup_payee_score(names: Iterable[str | None], incoming: str | None) -> float:
    """The ladder's payee evidence: the best of a row's strings against the
    incoming record's, a missing payee counting as neutral."""
    return best_payee_similarity(names, incoming, unknown=DEDUP_UNKNOWN_PAYEE_SCORE)


def dedup_score(payee_score: float, incoming_date: date, existing_date: date) -> float:
    """Combined evidence for an exact-amount pair. Date is weighted low
    because banks post 2-5 days after a person records the purchase; the
    payee carries most of the signal. Weights: date 20%, payee 80%."""
    proximity = date_proximity(incoming_date, existing_date, window_days=DEDUP_AUTO_DATE_MAX_DAYS)
    return round(proximity * 0.2 + payee_score * 0.8, 4)


@dataclass(frozen=True)
class MatchCandidate:
    """The slice of an existing row the ladder reads. Plain, so the ladder is
    testable without an ORM row."""

    id: uuid.UUID
    #: Every string the row keeps for its merchant — the user's payee and the
    #: bank's own strings. See `best_payee_similarity`.
    payee_strings: tuple[str | None, ...]
    #: The date to compare an incoming bank record against: the bank's own
    #: posting date when the row has one, because the incoming record's date
    #: is a bank date too and the two are then the same kind of fact. A row a
    #: person typed has no posting date and is compared on the date they
    #: entered — which is why the two can sit days apart and still be one
    #: transaction. Without this, a row the bank posted on the 25th but the
    #: user dated the 16th scored as nine days from its own re-issued
    #: posting, missed the auto threshold, and was written again.
    comparable_date: date
    #: The row carries the bank's own descriptor (DEDUP_STRUCTURAL_MIN_PAYEE).
    bank_words: bool
    #: The row is one side of a transfer, so its payee names an account.
    transfer_leg: bool

    @classmethod
    def from_row(cls, txn: Any, payee_name: str | None) -> "MatchCandidate":
        return cls(
            id=txn.id,
            payee_strings=(payee_name, txn.bank_payee, txn.import_description),
            comparable_date=txn.bank_posted_date or txn.date,
            bank_words=bool(txn.bank_payee or txn.import_description),
            transfer_leg=txn.transfer_id is not None,
        )


@dataclass(frozen=True)
class MatchDecision:
    action: Literal["auto", "review", "create"]
    candidate_id: uuid.UUID | None = None
    score: float = 0.0
    #: Days between the incoming record and the candidate's comparable date.
    days: int = 0


@dataclass(frozen=True)
class _Scored:
    candidate: MatchCandidate
    similarity: float
    days: int
    #: Signed: how many days AFTER the candidate's date the incoming record
    #: is dated. Positive is the ordinary shape of settlement — typed on the
    #: day of the purchase, posted by the bank later.
    lag: int
    score: float

    def decide(self, action: Literal["auto", "review"]) -> MatchDecision:
        return MatchDecision(action, self.candidate.id, self.score, self.days)


def decide_match(
    incoming_payee: str | None,
    incoming_date: date,
    is_posted: bool,
    candidates: Sequence[MatchCandidate],
) -> MatchDecision:
    """Decide how an incoming bank record relates to existing rows.

    Candidates already share the exact amount within the date window. The
    ladder: payee-driven auto-match on combined score, then structural
    auto-match (≤1 day), then settlement lag (a lone entry dated up to
    DEDUP_AUTO_DATE_MAX_DAYS before the posting), then review. Both
    structural rungs are for posted records only — a pending amount is
    provisional. A candidate is never silently ignored: an unmatched
    exact-amount neighbor left behind is how duplicate rows are born.

    The lag rung exists because the score alone cannot reach it. A person
    dates a purchase the day they make it and the bank posts it two to five
    days later, under a descriptor that only loosely resembles the payee they
    chose: at three days the score needs a payee similarity of 0.875 to merge
    unasked. A month of one household's sync queued fourteen such pairs for
    review and every one was accepted. It is deliberately narrower than the
    one-day rung in three ways, each a way the wider window is weaker
    evidence:

    - **one direction** — the entry is dated BEFORE the posting. A row typed
      for a purchase made after the bank's date is a different purchase more
      often than a mis-dated one, and stays a question;
    - **alone** — exactly one candidate within the window on either side.
      Two is a recurring charge until someone says otherwise; no payee margin
      settles it out here;
    - **names that agree, on any row** — the one-day rung excuses a typed
      payee ("Rent" against "CHECK 1234") and a missing one, because a day
      apart is near-certain on its own. Days apart it is not: a name that
      plainly differs sends the pair to review whoever wrote it, and so does
      a pair with no name on one side — neutral is not agreement. A transfer
      leg's name is an account's, which the bank never writes: there the
      bank calling its record a payment or a transfer, and naming nobody
      else, is the agreement.
    """
    if not candidates:
        return MatchDecision("create")

    scored: list[_Scored] = []
    for candidate in candidates:
        similarity = dedup_payee_score(candidate.payee_strings, incoming_payee)
        against = candidate.comparable_date
        lag = (incoming_date - against).days
        scored.append(
            _Scored(
                candidate,
                similarity,
                abs(lag),
                lag,
                dedup_score(similarity, incoming_date, against),
            )
        )

    best = max(scored, key=lambda s: s.score)
    if best.score >= DEDUP_AUTO_MATCH_THRESHOLD:
        if best.days <= DEDUP_AUTO_DATE_MAX_DAYS:
            return best.decide("auto")
        # A candidate this strong but this distant (long settlement? weekly
        # recurring charge?) makes every structural shortcut below unsafe —
        # a human sorts it out.
        return best.decide("review")

    if is_posted:
        near = [s for s in scored if s.days <= DEDUP_TIGHT_DATE_DAYS]
        if len(near) == 1:
            only = near[0]
            # Same amount, a day apart, nothing else in reach — near-certain
            # identity, unless the bank's own descriptor on the row says
            # otherwise (see DEDUP_STRUCTURAL_MIN_PAYEE).
            if only.candidate.bank_words and only.similarity < DEDUP_STRUCTURAL_MIN_PAYEE:
                return only.decide("review")
            return only.decide("auto")
        if len(near) > 1:
            # Same-amount, same-day rows (recurring purchases, split legs):
            # payee similarity is the only disambiguator left. A clear winner
            # takes the match; a near-tie goes to human review over a guess.
            near.sort(key=lambda s: (-s.similarity, s.days))
            if near[0].similarity - near[1].similarity >= DEDUP_TIEBREAK_MARGIN:
                return near[0].decide("auto")
            return near[0].decide("review")

        # Nothing within a day. Settlement lag — see the docstring.
        in_reach = [s for s in scored if s.days <= DEDUP_AUTO_DATE_MAX_DAYS]
        if len(in_reach) == 1:
            only = in_reach[0]
            named = bool(incoming_payee) and any(
                isinstance(n, str) and n for n in only.candidate.payee_strings
            )
            agrees = (named and only.similarity >= DEDUP_STRUCTURAL_MIN_PAYEE) or (
                only.candidate.transfer_leg
                and names_a_transfer(incoming_payee, only.candidate.payee_strings[0])
            )
            if only.lag > 0 and agrees:
                return only.decide("auto")
            return only.decide("review")

    return best.decide("review")


def settles_within(decision: MatchDecision, reach_days: int | None) -> bool:
    """Whether a decision may be acted on in the pass that reaches
    `reach_days`; None is the last pass, where everything is.

    Both callers post in passes of widening reach (`MATCH_PASS_REACH`),
    because the order records arrive in is not evidence. A record whose own
    twin is a day away must not lose it to a record processed earlier that
    had no twin and reached out for the nearest one — and having consumed it,
    sent the next record reaching further still. So every record that can
    claim a row on its own day claims first, then every record that can
    claim one a day away, and only then may the rest look wider.

    The middle pass arrived with the settlement-lag rung: before it, nothing
    acted unasked beyond a day except on a strong payee match, so two passes
    were enough. With a rung that reaches five days on structure alone, a
    record with no twin could take the row the next record sits a day from.
    """
    if reach_days is None:
        return True
    return decision.action == "auto" and decision.days <= reach_days


# ─── The same question, asked from the other side ────────────────────────────
#
# The ladder is written for a bank record arriving beside rows that already
# exist. A person also types a row AFTER the bank's copy is in: the sync ran
# at noon, the receipt came out of a pocket at six. Nothing compared the two —
# three such pairs sat in one household's register for a month, side by side,
# with no match record ever written.
#
# There is no second ladder for it. Each bank row near the entered one is put
# back in the position it held when it arrived — it is the incoming record,
# the unlinked rows around it are the candidates — and `decide_match` is asked
# again. The entered row is matched only where a bank row's own decision picks
# it. What is new is only what follows: more than one bank row may pick the
# same entered row, and something has to say which.


@dataclass(frozen=True)
class BankClaim:
    """A bank row whose decision, asked again, picks the entered row."""

    bank_row_id: uuid.UUID
    decision: MatchDecision


def settle_claims(
    claims: Sequence[BankClaim],
) -> tuple[BankClaim, Literal["auto", "review"]] | None:
    """Which bank row an entered row belongs to, when several claim it, and
    whether that may be acted on unasked.

    The sync's own order (`MATCH_PASS_REACH`), for the sync's own reason: a
    bank row on the entered row's day claims before one a day off, and that
    before anything further. Within one reach:

    - one claim is the answer, with the action the ladder gave it;
    - two or more is a question. Two bank rows of one amount equally near one
      typed row are two charges and one entry, and nothing here knows which
      charge the person meant — the strongest is proposed, never merged.

    None when nothing claims the row.
    """
    for reach in MATCH_PASS_REACH:
        within = [c for c in claims if settles_within(c.decision, reach)]
        if len(within) == 1:
            only = within[0]
            return only, "auto" if only.decision.action == "auto" else "review"
        if within:
            return max(within, key=lambda c: (c.decision.score, -c.decision.days)), "review"
    return None


#: What matching may do with a row that was just entered or edited, by where
#: the row came from: fold the bank's copy into it, only ask, or stay out.
ReverseMatchMode = Literal["merge", "suggest"]


def reverse_match_mode(created_via: str | None) -> ReverseMatchMode | None:
    """How far matching may go for a row of this origin.

    - a row a person typed, or a schedule posted for them, **merges**: the
      person said what it is, and the bank's copy is the uncategorized twin
      they would otherwise have to find and merge by hand;
    - a row the AI read off a receipt or a sentence only **suggests** — its
      amount and date are a reading, not a statement — and so does a
      file-imported row someone has since edited;
    - the bank's own rows and the app's projections are never the entered
      side at all (None): one is the other half of the question, the other is
      retired by the ledger rule and never matched (`MATCHABLE_ROW`).

    A transfer leg is no exception. It used to only ask, because a merge on a
    leg can reach into a second account — but that is true only when the
    bank's row is a leg too, which `_may_fold` checks on the pair. So every
    card payment entered by hand came back as a duplicate to settle.
    """
    if created_via in ("sync", PROJECTION_ORIGIN):
        return None
    if created_via in FILE_IMPORT_ORIGINS:
        return "suggest"
    if created_via is not None and created_via.startswith("ai"):
        return "suggest"
    return "merge"
