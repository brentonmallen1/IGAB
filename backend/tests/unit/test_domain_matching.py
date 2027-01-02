"""The dedup ladder — domain.matching.decide_match.

One ladder for every caller: the SimpleFIN sync posts every feed record
through it, the CSV import every file line, and a row typed after the bank's
copy is already in asks it from the bank row's side. These tests moved here
with it from the sync's own suite; the cases a bank CSV over another app's
history adds are at the bottom.
"""

import uuid
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from igab.domain.matching import (
    DEDUP_AUTO_DATE_MAX_DAYS,
    DEDUP_AUTO_MATCH_THRESHOLD,
    DEDUP_STRUCTURAL_MIN_PAYEE,
    DEDUP_TIGHT_DATE_DAYS,
    MATCH_PASS_REACH,
    BankClaim,
    MatchCandidate,
    MatchDecision,
    decide_match,
    reverse_match_mode,
    settle_claims,
    settles_within,
)

TODAY = date(2026, 3, 16)


def _candidate(
    *,
    days_ago: int = 0,
    payee: str | None = None,
    bank_payee: str | None = None,
    import_description: str | None = None,
    bank_posted_date: date | None = None,
    transfer_id: uuid.UUID | None = None,
) -> MatchCandidate:
    row = SimpleNamespace(
        id=uuid.uuid4(),
        date=TODAY - timedelta(days=days_ago),
        bank_payee=bank_payee,
        import_description=import_description,
        bank_posted_date=bank_posted_date,
        transfer_id=transfer_id,
    )
    return MatchCandidate.from_row(row, payee)


class TestMatchCandidate:
    def test_reads_every_string_the_row_keeps(self):
        c = _candidate(payee="Trader Joe's", bank_payee="TJ #552", import_description="TJ")
        assert c.payee_strings == ("Trader Joe's", "TJ #552", "TJ")
        assert c.bank_words is True

    def test_a_typed_row_has_no_bank_words(self):
        assert _candidate(payee="Rent").bank_words is False

    def test_compares_on_the_banks_posting_date_when_there_is_one(self):
        posted = TODAY + timedelta(days=9)
        assert _candidate(days_ago=0, bank_posted_date=posted).comparable_date == posted
        assert _candidate(days_ago=2).comparable_date == TODAY - timedelta(days=2)


class TestMatchDecision:
    """Pure decision-ladder tests. Candidates already share the exact amount
    within the ±10 day search window (SQL guarantees that); the ladder only
    chooses between auto / review / create. Auto-matching is confined to
    ±5 days — candidates beyond that only ever reach review."""

    def test_no_candidates_creates(self) -> None:
        d = decide_match("STARBUCKS", TODAY, True, [])
        assert d.action == "create"
        assert d.candidate_id is None

    def test_renamed_payee_same_day_auto_matches(self) -> None:
        """The user renamed the payee in another app, and the bank descriptor
        shares no words with it — exact amount + same day must still
        auto-match instead of silently duplicating."""
        cand = _candidate(days_ago=0, payee="Bread Financial")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, True, [cand])
        assert d.action == "auto"
        assert d.candidate_id == cand.id

    def test_bank_descriptor_that_contradicts_the_feed_goes_to_review(self) -> None:
        """The structural shortcut takes a lone same-amount row a day away
        regardless of payee — which is right for a row a person typed
        ("Rent" never resembles "CHECK 1234") and wrong when the row carries
        the bank's own words: "HOME DEPOT" and "TRADER JOE'S" the same day
        are two purchases, and merging them loses one."""
        cand = _candidate(days_ago=0, payee="Home Depot", bank_payee="HOME DEPOT #4411")
        d = decide_match("TRADER JOE'S #552", TODAY, True, [cand])
        assert d.action == "review"
        assert d.candidate_id == cand.id

    def test_a_file_descriptor_on_the_row_counts_as_bank_words(self) -> None:
        """A row a CSV wrote keeps the file's descriptor in
        import_description — the bank's words, the same as a feed's."""
        cand = _candidate(days_ago=0, payee="Home Depot", import_description="HOME DEPOT #4411")
        d = decide_match("TRADER JOE'S #552", TODAY, True, [cand])
        assert d.action == "review"

    def test_bank_descriptor_that_agrees_still_auto_matches(self) -> None:
        cand = _candidate(days_ago=1, payee="Trader Joe's", bank_payee="TRADER JOE'S #552")
        d = decide_match("TRADER JOES 552", TODAY, True, [cand])
        assert d.action == "auto"

    def test_check_descriptor_one_day_off_auto_matches(self) -> None:
        cand = _candidate(days_ago=1, payee="Lawn Service")
        d = decide_match("CHECK # 1234", TODAY, True, [cand])
        assert d.action == "auto"
        assert d.candidate_id == cand.id

    def test_dissimilar_payee_two_days_off_goes_to_review(self) -> None:
        """Outside the tight window, payee dissimilarity means real doubt —
        create the row but queue it for human review, never silently."""
        cand = _candidate(days_ago=2, payee="Bread Financial")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, True, [cand])
        assert d.action == "review"
        assert d.candidate_id == cand.id
        assert d.score > 0.0

    def test_similar_payee_two_days_off_still_auto_matches(self) -> None:
        """Strong payee similarity auto-matches at any distance inside the
        auto radius."""
        cand = _candidate(days_ago=2, payee="Whole Foods Market")
        d = decide_match("WHOLE FOODS MARKET #123", TODAY, True, [cand])
        assert d.action == "auto"
        assert d.candidate_id == cand.id
        assert d.score >= DEDUP_AUTO_MATCH_THRESHOLD

    def test_two_same_day_lookalikes_go_to_review(self) -> None:
        """Two identical-amount same-day candidates with equally weak payee
        similarity: guessing would corrupt one of them — review instead."""
        a = _candidate(days_ago=0, payee="Lunch")
        b = _candidate(days_ago=0, payee="Lunch")
        d = decide_match("SQ *FOOD TRUCK", TODAY, True, [a, b])
        assert d.action == "review"

    def test_same_day_pair_with_clear_payee_winner_auto_matches(self) -> None:
        with patch(
            "igab.domain.matching.best_payee_similarity",
            side_effect=lambda names, other, **_: {"close": 0.62, "far": 0.30}[names[0]],
        ):
            close = _candidate(days_ago=0, payee="close")
            far = _candidate(days_ago=0, payee="far")
            d = decide_match("BANK DESCRIPTOR", TODAY, True, [close, far])
        assert d.action == "auto"
        assert d.candidate_id == close.id

    def test_same_day_pair_below_margin_goes_to_review(self) -> None:
        with patch(
            "igab.domain.matching.best_payee_similarity",
            side_effect=lambda names, other, **_: {"close": 0.45, "far": 0.40}[names[0]],
        ):
            close = _candidate(days_ago=0, payee="close")
            far = _candidate(days_ago=0, payee="far")
            d = decide_match("BANK DESCRIPTOR", TODAY, True, [close, far])
        assert d.action == "review"

    def test_far_candidates_do_not_block_structural_match(self) -> None:
        """A second candidate 3 days out does not make the same-day one
        ambiguous — date proximity disambiguates recurring amounts."""
        near = _candidate(days_ago=0, payee="Bread Financial")
        far = _candidate(days_ago=3, payee="Card Payment")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, True, [near, far])
        assert d.action == "auto"
        assert d.candidate_id == near.id

    def test_missing_payees_tight_window_auto_matches(self) -> None:
        """Neutral 0.5 similarity on both sides: structure still decides."""
        cand = _candidate(days_ago=1, payee=None)
        d = decide_match("", TODAY, True, [cand])
        assert d.action == "auto"

    def test_pending_feed_row_never_structurally_matches(self) -> None:
        """Pending amounts are provisional (tips, gas holds) — a same-day
        dissimilar candidate goes to review, not auto."""
        cand = _candidate(days_ago=0, payee="Bread Financial")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, False, [cand])
        assert d.action == "review"

    def test_pending_feed_row_still_payee_matches(self) -> None:
        cand = _candidate(days_ago=0, payee="Whole Foods Market")
        d = decide_match("WHOLE FOODS MARKET #123", TODAY, False, [cand])
        assert d.action == "auto"

    def test_window_edge_dissimilar_goes_to_review(self) -> None:
        cand = _candidate(days_ago=5, payee="Bread Financial")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, True, [cand])
        assert d.action == "review"
        assert d.candidate_id == cand.id

    def test_settlement_lag_candidate_reviews_instead_of_silent_create(self) -> None:
        """A card payment the user dated the 15th posted the 22nd — 7 days
        out, beyond the old ±5 search window, so it silently duplicated. The
        widened window must surface it for review."""
        cand = _candidate(days_ago=7, payee="Sapphire")
        d = decide_match("SAPPHIRE CARD ONLINE PAYMENT", TODAY, True, [cand])
        assert d.action == "review"
        assert d.candidate_id == cand.id

    def test_identical_payee_beyond_auto_radius_never_auto_matches(self) -> None:
        """An identical payee a week out is as likely a weekly recurring
        charge as a settlement-lagged duplicate — review, never auto."""
        cand = _candidate(days_ago=7, payee="Spotify")
        d = decide_match("SPOTIFY", TODAY, True, [cand])
        assert d.action == "review"
        assert d.candidate_id == cand.id

    def test_strong_far_candidate_blocks_structural_shortcut(self) -> None:
        """A perfect-payee candidate 7 days out plus a weak same-day one is
        genuinely ambiguous — review, not a silent structural pick."""
        far_strong = _candidate(days_ago=7, payee="Spotify")
        near_weak = _candidate(days_ago=0, payee="Lunch Money")
        d = decide_match("SPOTIFY", TODAY, True, [far_strong, near_weak])
        assert d.action == "review"

    def test_weak_far_candidates_do_not_block_structural_match(self) -> None:
        """Weak candidates in the widened 6–10 day band leave the same-day
        singleton auto-match intact."""
        near = _candidate(days_ago=0, payee="Bread Financial")
        far = _candidate(days_ago=8, payee="Card Payment")
        d = decide_match("COMENITY PAY VI WEB PYMT", TODAY, True, [near, far])
        assert d.action == "auto"
        assert d.candidate_id == near.id

    def test_decision_days_are_measured_on_the_comparable_date(self) -> None:
        """A row the bank posted on the 25th that the user dated the 16th is
        the same day as its own re-issued posting, not nine days off."""
        cand = _candidate(days_ago=9, payee="Harborstone Mortgage", bank_posted_date=TODAY)
        d = decide_match("HARBORSTONE MTG PMT", TODAY, True, [cand])
        assert d.days == 0
        assert d.action == "auto"


def _similarity(value: float):
    """Fix the payee evidence, so a rung's boundary is tested and not the
    fuzzy matcher's opinion of two made-up strings."""
    return patch("igab.domain.matching.best_payee_similarity", return_value=value)


class TestSettlementLag:
    """The rung between "a day apart" and "ask": a lone entry the person
    dated a few days before the bank posted it.

    Reported from a month of one household's sync. Fourteen pairs were queued
    for review — typed on the day of the purchase, posted two to five days
    later under a descriptor that only loosely resembled the payee — and
    every one was accepted. The score alone needs a similarity of 0.875 to
    merge at three days."""

    def test_lone_entry_four_days_before_the_posting_auto_matches(self) -> None:
        cand = _candidate(days_ago=4, payee="Corner Bakery")
        with _similarity(0.7):
            d = decide_match("SQ *CORNER BKRY 0412", TODAY, True, [cand])
        assert d.score < DEDUP_AUTO_MATCH_THRESHOLD  # the score alone would only ask
        assert (d.action, d.candidate_id, d.days) == ("auto", cand.id, 4)

    def test_five_days_is_inside_and_six_is_a_question(self) -> None:
        with _similarity(0.7):
            inside = decide_match(
                "BANK", TODAY, True, [_candidate(days_ago=DEDUP_AUTO_DATE_MAX_DAYS, payee="x")]
            )
            outside = decide_match(
                "BANK", TODAY, True, [_candidate(days_ago=DEDUP_AUTO_DATE_MAX_DAYS + 1, payee="x")]
            )
        assert (inside.action, outside.action) == ("auto", "review")

    def test_an_entry_dated_after_the_posting_stays_a_question(self) -> None:
        """Typed for a purchase made after the bank's date: a different
        purchase more often than a mis-dated one."""
        cand = _candidate(days_ago=-3, payee="Corner Bakery")
        with _similarity(0.7):
            d = decide_match("SQ *CORNER BKRY 0412", TODAY, True, [cand])
        assert (d.action, d.candidate_id) == ("review", cand.id)

    def test_two_entries_inside_five_days_go_to_review(self) -> None:
        """A recurring charge until someone says otherwise. No payee margin
        settles it out here, as it may within a day."""
        a = _candidate(days_ago=2, payee="close")
        b = _candidate(days_ago=4, payee="far")
        with patch(
            "igab.domain.matching.best_payee_similarity",
            side_effect=lambda names, other, **_: {"close": 0.75, "far": 0.3}[names[0]],
        ):
            d = decide_match("BANK DESCRIPTOR", TODAY, True, [a, b])
        assert d.action == "review"

    def test_an_entry_on_the_other_side_of_the_posting_also_makes_two(self) -> None:
        before = _candidate(days_ago=3, payee="x")
        after = _candidate(days_ago=-2, payee="x")
        with _similarity(0.7):
            d = decide_match("BANK", TODAY, True, [before, after])
        assert d.action == "review"

    def test_a_candidate_past_five_days_does_not_make_two(self) -> None:
        near = _candidate(days_ago=3, payee="x")
        far = _candidate(days_ago=9, payee="x")
        with _similarity(0.7):
            d = decide_match("BANK", TODAY, True, [near, far])
        assert (d.action, d.candidate_id) == ("auto", near.id)

    def test_a_typed_name_that_contradicts_goes_to_review(self) -> None:
        """Unlike the one-day rung, which excuses a typed payee: "Rent" a day
        from "CHECK 1234" is one payment, and three days from it is a
        question."""
        cand = _candidate(days_ago=3, payee="Rent")
        with _similarity(DEDUP_STRUCTURAL_MIN_PAYEE - 0.01):
            d = decide_match("CHECK # 1234", TODAY, True, [cand])
        assert (d.action, d.candidate_id) == ("review", cand.id)

    def test_the_floor_itself_is_agreement(self) -> None:
        cand = _candidate(days_ago=3, payee="x")
        with _similarity(DEDUP_STRUCTURAL_MIN_PAYEE):
            assert decide_match("BANK", TODAY, True, [cand]).action == "auto"

    def test_a_pair_with_no_name_on_one_side_stays_a_question(self) -> None:
        """Neutral is not agreement. The one-day rung merges a payee-less
        pair; days apart, nothing says they are the same purchase."""
        nameless_row = decide_match("BANK", TODAY, True, [_candidate(days_ago=3, payee=None)])
        nameless_record = decide_match("", TODAY, True, [_candidate(days_ago=3, payee="Lunch")])
        assert (nameless_row.action, nameless_record.action) == ("review", "review")

    @pytest.mark.parametrize(
        ("bank_text", "transfer_id", "action"),
        [
            ("ONLINE PAYMENT THANK YOU", uuid.uuid4(), "auto"),
            # A bill says "payment" too, and names who it paid.
            ("NORTHWIND ELECTRIC BILL PAYMENT", uuid.uuid4(), "review"),
            # A purchase of the same amount is no card payment.
            ("HOME DEPOT 4410", uuid.uuid4(), "review"),
            # The wording is evidence about a transfer, not about a purchase.
            ("ONLINE PAYMENT THANK YOU", None, "review"),
        ],
    )
    def test_a_transfer_leg_agrees_with_a_record_that_calls_itself_one(
        self, bank_text: str, transfer_id: uuid.UUID | None, action: str
    ) -> None:
        """A leg's payee is the other account's name, which the bank never
        writes: every card payment entered a few days early was a question."""
        cand = _candidate(days_ago=3, payee="Transfer : Sapphire Visa", transfer_id=transfer_id)
        with _similarity(DEDUP_STRUCTURAL_MIN_PAYEE - 0.01):
            assert decide_match(bank_text, TODAY, True, [cand]).action == action

    def test_a_pending_record_never_uses_the_lag_rung(self) -> None:
        """A hold's amount is provisional — a tip, a fuel pre-authorisation."""
        cand = _candidate(days_ago=3, payee="Corner Bakery")
        with _similarity(0.7):
            d = decide_match("SQ *CORNER BKRY 0412", TODAY, False, [cand])
        assert d.action == "review"

    def test_a_row_within_a_day_is_decided_by_the_one_day_rung(self) -> None:
        """The lag rung runs only when nothing is within a day: a contradicted
        bank row a day away is a question, and a lone lagged entry beside it
        does not get to answer for it."""
        near = _candidate(days_ago=1, payee="Home Depot", bank_payee="HOME DEPOT #4411")
        lagged = _candidate(days_ago=4, payee="x")
        with patch(
            "igab.domain.matching.best_payee_similarity",
            side_effect=lambda names, other, **_: 0.3 if names[0] == "Home Depot" else 0.7,
        ):
            d = decide_match("TRADER JOE'S #552", TODAY, True, [near, lagged])
        assert (d.action, d.candidate_id) == ("review", near.id)


class TestMatchPasses:
    def test_the_passes_reach_a_day_further_each_time_and_then_everything(self) -> None:
        assert MATCH_PASS_REACH == (0, DEDUP_TIGHT_DATE_DAYS, None)

    def test_only_a_same_day_auto_match_settles_first(self) -> None:
        cid = uuid.uuid4()
        assert settles_within(MatchDecision("auto", cid, 0.9, 0), 0)
        assert not settles_within(MatchDecision("auto", cid, 0.9, 1), 0)
        assert not settles_within(MatchDecision("review", cid, 0.6, 0), 0)
        assert not settles_within(MatchDecision("create"), 0)

    def test_a_day_away_settles_second_and_a_lagged_match_waits(self) -> None:
        cid = uuid.uuid4()
        assert settles_within(MatchDecision("auto", cid, 0.6, 1), 1)
        assert not settles_within(MatchDecision("auto", cid, 0.6, 4), 1)
        assert not settles_within(MatchDecision("review", cid, 0.6, 1), 1)

    def test_everything_settles_in_the_last_pass(self) -> None:
        cid = uuid.uuid4()
        for decision in (
            MatchDecision("auto", cid, 0.6, 4),
            MatchDecision("review", cid, 0.6, 7),
            MatchDecision("create"),
        ):
            assert settles_within(decision, None)


class TestBankFileOverCleanedPayees:
    """What a bank CSV meets when the account's history came from another
    app: cleaned payees on one side, raw descriptors on the other, posted the
    same day or a few days later. Every one of these is a row already here."""

    def test_cleaned_name_against_a_raw_descriptor_three_days_later(self) -> None:
        cand = _candidate(days_ago=3, payee="Trader Joe's")
        d = decide_match("TRADER JOE'S #552 SEATTLE WA", TODAY, True, [cand])
        assert d.action == "auto"

    def test_payroll_descriptor_two_days_later(self) -> None:
        cand = _candidate(days_ago=2, payee="Northwind Payserv")
        d = decide_match("NORTHWIND PAYSERV DIR DEP", TODAY, True, [cand])
        assert d.action == "auto"

    def test_case_alone_never_separates_two_spellings(self) -> None:
        cand = _candidate(days_ago=3, payee="trader joe's")
        d = decide_match("TRADER JOE'S", TODAY, True, [cand])
        assert d.action == "auto"
        assert d.score >= DEDUP_AUTO_MATCH_THRESHOLD


def _claim(action: str, days: int, score: float = 0.7) -> BankClaim:
    return BankClaim(uuid.uuid4(), MatchDecision(action, uuid.uuid4(), score, days))  # type: ignore[arg-type]


class TestSettleClaims:
    """Several bank rows may each say an entered row is theirs."""

    def test_nothing_claims_it(self) -> None:
        assert settle_claims([]) is None

    @pytest.mark.parametrize("action", ["auto", "review"])
    def test_a_lone_claim_keeps_the_ladders_action(self, action: str) -> None:
        claim = _claim(action, 2)
        assert settle_claims([claim]) == (claim, action)

    def test_the_same_day_claims_before_a_day_off(self) -> None:
        """The sync's own order: its passes of widening reach."""
        same_day, next_day = _claim("auto", 0), _claim("auto", 1)
        assert settle_claims([next_day, same_day]) == (same_day, "auto")

    def test_a_day_off_claims_before_anything_further(self) -> None:
        next_day, lagged = _claim("auto", 1), _claim("auto", 4, score=0.95)
        assert settle_claims([lagged, next_day]) == (next_day, "auto")

    def test_two_equally_near_is_a_question_about_the_stronger(self) -> None:
        """Two charges, one entry: never merged, whatever each said."""
        weak, strong = _claim("auto", 0, score=0.81), _claim("auto", 0, score=0.92)
        assert settle_claims([weak, strong]) == (strong, "review")

    def test_a_sure_claim_beside_a_question_is_still_a_question(self) -> None:
        """Neither settles before the last pass, and there both do: two bank
        rows of one amount pointing at one entry, however sure one of them
        is. The stronger is proposed."""
        wonders, sure = _claim("review", 0, score=0.6), _claim("auto", 3, score=0.71)
        assert settle_claims([wonders, sure]) == (sure, "review")

    def test_two_questions_propose_the_stronger(self) -> None:
        one, other = _claim("review", 7, score=0.5), _claim("review", 2, score=0.6)
        assert settle_claims([one, other]) == (other, "review")


class TestReverseMatchMode:
    @pytest.mark.parametrize(
        ("created_via", "mode"),
        [
            ("manual", "merge"),
            ("scheduled", "merge"),
            # Rows from before the column existed were typed or imported; the
            # change log calls them manual too (`source_for`).
            (None, "merge"),
            ("ai_receipt", "suggest"),
            ("ai_nl", "suggest"),
            ("import", "suggest"),
            ("ynab", "suggest"),
            ("sync", None),
            ("projection", None),
        ],
    )
    def test_by_origin(self, created_via: str | None, mode: str | None) -> None:
        assert reverse_match_mode(created_via) == mode
