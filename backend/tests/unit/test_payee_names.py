"""domain.payee_names: the noise a bank appends is not the merchant."""

import json
import re
from pathlib import Path

import pytest
from rapidfuzz import fuzz

from igab.domain.payee_names import (
    MATCH_PATTERN_MAX,
    dedupe_samples,
    derived_match_patterns,
    distinctive_key,
    future_variants,
    names_a_transfer,
    pattern_matches,
    rank_match_patterns,
    samples_from_legacy,
    similarity_key,
)

#: Run by the frontend too (payeeSamples.test.ts) — one rule, two languages.
_SAMPLE_CASES = json.loads(
    (Path(__file__).resolve().parents[3] / "shared" / "sample_cases.json").read_text()
)["cases"]


@pytest.mark.parametrize(
    ("name", "key"),
    [
        ("EMPLOYER PAYROLL #4821", "employer payroll"),
        ("ACME CORP PAYROLL #1234567890", "acme corp payroll"),
        # Date-like tokens: six digits, or six digits split by slashes — count
        # the digits in the token, not a run of three.
        ("EMPLOYER PAYROLL 240815", "employer payroll"),
        ("ACH DEPOSIT PAYROLL 08/15/26", "ach deposit payroll"),
        ("PAYROLL 2026-08-15 REF 88231", "payroll ref"),
        ("AMZN Mktp US*1A2B3", "amzn mktp us"),
        ("STARBUCKS #1234", "starbucks"),
        # A marker with no digit behind it is the name — Square prefixes its
        # merchants "SQ *", Toast "TST*".
        ("SQ *COFFEE HOUSE", "sq coffee house"),
        ("TST* BURGER JOINT", "tst burger joint"),
        # One or two digits are names, not noise.
        ("Rental Unit 1", "rental unit 1"),
        ("7-Eleven", "7 eleven"),
        ("Forever 21 #204", "forever 21"),
        ("24 Hour Fitness", "24 hour fitness"),
        ("H&R Block", "h&r block"),
        ("The Home Depot", "the home depot"),
        # Stripping would leave nothing: fall back to the collapsed name.
        ("1-800-FLOWERS", "1 800 flowers"),
        ("#1234", "1234"),
    ],
)
def test_similarity_key(name: str, key: str) -> None:
    assert similarity_key(name) == key


def test_the_key_is_what_lets_payroll_postings_agree() -> None:
    a, b = "ACME CORP PAYROLL #1234567890", "ACME CORP PAYROLL #9876543210"
    # The raw strings miss the Balanced (75) threshold; the keys are identical.
    assert fuzz.token_set_ratio(a.lower(), b.lower()) < 75
    assert fuzz.token_set_ratio(similarity_key(a), similarity_key(b)) == 100


@pytest.mark.parametrize("case", _SAMPLE_CASES, ids=[c["note"] for c in _SAMPLE_CASES])
def test_dedupe_samples_shared_cases(case: dict) -> None:
    assert dedupe_samples(case["parts"]) == case["samples"]


class TestSamplesFromLegacy:
    def test_the_old_comma_string_splits_one_last_time(self) -> None:
        assert samples_from_legacy("NORTHWIND PAYROLL, northwind payroll , NORTHWIND PAYSERV") == [
            "NORTHWIND PAYROLL",
            "NORTHWIND PAYSERV",
        ]

    def test_a_list_is_normalized_and_anything_else_is_empty(self) -> None:
        assert samples_from_legacy([" A ", "a", "B"]) == ["A", "B"]
        assert samples_from_legacy(None) == []
        assert samples_from_legacy(42) == []


class TestRankMatchPatterns:
    NAMES = ["ACH DEPOSIT PAYROLL 88", "ACH DEPOSIT PAYROLL 99"]

    def test_keeps_the_proposal_order_among_equals(self) -> None:
        proposed = ["^ACH DEPOSIT PAYROLL ", "DEPOSIT PAYROLL", "PAYROLL"]
        assert rank_match_patterns(proposed, self.NAMES, 3) == proposed

    def test_a_pattern_the_next_posting_slips_past_ranks_below_one_it_does_not(self) -> None:
        """What "the suggestion is too specific" was: the model is asked for
        most-specific-first, the editors fill in the first, and the first
        closed with `$`. Both match today's names; only one matches a posting
        with a reference after the number."""
        proposed = ["^ACH DEPOSIT PAYROLL [0-9]+$", "^ACH DEPOSIT PAYROLL "]
        assert rank_match_patterns(proposed, self.NAMES, 3) == [
            "^ACH DEPOSIT PAYROLL ",
            "^ACH DEPOSIT PAYROLL [0-9]+$",
        ]

    def test_a_copied_reference_code_ranks_below_the_stem(self) -> None:
        names = ["AMZN Mktp US*1A2B3"]
        proposed = [r"^AMZN Mktp US\*1A2B3", "^AMZN Mktp US"]
        assert rank_match_patterns(proposed, names, 3)[0] == "^AMZN Mktp US"

    def test_a_pinned_reference_shape_ranks_below_the_stem(self) -> None:
        names = ["NORTHWIND PAYSERV PAYROLL 260801", "NORTHWIND PAYSERV PAYROLL 260815"]
        proposed = [r"^NORTHWIND PAYSERV PAYROLL \d{6}", "^NORTHWIND PAYSERV PAYROLL "]
        assert rank_match_patterns(proposed, names, 3)[0] == "^NORTHWIND PAYSERV PAYROLL "

    def test_catching_a_stranger_is_still_worse_than_missing_a_posting(self) -> None:
        """Generality is only preferred among patterns that are equally safe:
        `^A` survives every future posting and files Aldi under payroll."""
        proposed = ["^A", "^ACH DEPOSIT PAYROLL [0-9]+$"]
        ranked = rank_match_patterns(proposed, self.NAMES, 3, avoid=["Aldi"])
        assert ranked[0] == "^ACH DEPOSIT PAYROLL [0-9]+$"

    def test_a_pattern_too_long_to_save_is_not_offered(self) -> None:
        """The alternation of a payee with many samples outgrew the column,
        was filled in, and was refused on save with nothing said."""
        too_long = "^ACH" + "(?:)" * MATCH_PATTERN_MAX
        assert rank_match_patterns([too_long, "^ACH"], self.NAMES, 3) == ["^ACH"]

    def test_wider_coverage_ranks_first(self) -> None:
        # "PAYROLL 88" misses the second name: offered, but after the one that
        # matches both — the caller shows the count beside each.
        assert rank_match_patterns(["PAYROLL 88", "^ACH"], self.NAMES, 3) == ["^ACH", "PAYROLL 88"]

    def test_one_stray_sample_does_not_blank_the_answer(self) -> None:
        # A bank name split on its own comma leaves "JANE" in the list; the
        # obvious pattern still comes back, 20 of 21.
        names = [f"NORTHWIND PAYSERV PAYROLL 2608{d:02d} 1000000000{d:02d}" for d in range(1, 21)]
        names.append("JANE")
        assert rank_match_patterns(["^NORTHWIND PAYSERV PAYROLL "], names, 3) == [
            "^NORTHWIND PAYSERV PAYROLL "
        ]

    def test_matching_nothing_is_dropped(self) -> None:
        assert rank_match_patterns(["RENT", "^ACH"], self.NAMES, 3) == ["^ACH"]

    def test_invalid_blank_and_non_string_candidates_are_dropped(self) -> None:
        assert rank_match_patterns(["([bad", "  ", 42, None, "^ACH"], self.NAMES, 3) == ["^ACH"]

    def test_duplicates_collapse_and_the_limit_holds(self) -> None:
        proposed = ["^ACH", "^ACH", "DEPOSIT", "PAYROLL", "ACH"]
        assert rank_match_patterns(proposed, self.NAMES, 3) == ["^ACH", "DEPOSIT", "PAYROLL"]

    def test_a_trailing_space_survives_the_trim(self) -> None:
        assert rank_match_patterns(["^ACH DEPOSIT PAYROLL \n"], self.NAMES, 3) == [
            "^ACH DEPOSIT PAYROLL "
        ]


class TestPatternMatches:
    def test_case_insensitive_and_unanchored(self) -> None:
        assert pattern_matches("payroll", "ACH DEPOSIT PAYROLL 123")
        assert pattern_matches("^ACH DEPOSIT PAYROLL ", "ach deposit payroll 99")

    def test_no_match(self) -> None:
        assert not pattern_matches("^PAYROLL", "ACH DEPOSIT PAYROLL 123")

    def test_a_bad_pattern_raises_rather_than_answering(self) -> None:
        with pytest.raises(re.error):
            pattern_matches("([bad", "anything")


class TestDistinctiveKey:
    """Is there a merchant in this string at all?

    The question `similarity_key` cannot answer, and the one that decides
    whether fuzzy matching may run. `token_set_ratio` scores a subset 100, so
    a raw name made only of banking vocabulary ties at 100 against every payee
    containing one of its words and the "best" match is whichever the loop
    reached first.
    """

    #: What SimpleFIN actually sent on the Sapphire register, verbatim. The first
    #: two filed $4,180 of card payments into the Internet envelope and three
    #: interest charges into Ready to Assign.
    @pytest.mark.parametrize(
        "raw",
        [
            "Payment",
            "Interest Charge",
            "ONLINE PAYMENT, THANK YOU",
            "PENDING PURCHASE",
            "ACH CREDIT",
            "Refund",
        ],
    )
    def test_a_name_that_is_all_banking_vocabulary_has_no_merchant(self, raw: str) -> None:
        assert distinctive_key(raw) == ""

    @pytest.mark.parametrize(
        ("raw", "key"),
        [
            # The generic word goes, the merchant stays.
            ("Att Payment Jane Doe", "att jane doe"),
            ("Interest Payment", ""),
            ("SAPPHIRE CARD ONLINE PAYMENT 260816", "sapphire"),
            # Untouched: no banking vocabulary in them at all.
            ("Northwind Payserv", "northwind payserv"),
            ("Honda Financial", "honda financial"),
            ("Nordstrom Rack", "nordstrom rack"),
            ("Apple Pay", "apple pay"),
        ],
    )
    def test_only_the_banking_words_are_dropped(self, raw: str, key: str) -> None:
        assert distinctive_key(raw) == key

    def test_it_does_not_change_similarity_key(self) -> None:
        """The comparison key is Payee Cleanup's too, and dropping these words
        from it would make "Interest Payment" and "Att Payment Jane Doe"
        *more* alike, not less. Two questions, two functions."""
        assert similarity_key("Payment") == "payment"
        assert similarity_key("Interest Charge") == "interest charge"


class TestSubsetMatchingStaysCorrect:
    """The subset rule is not the bug — only a subset with no merchant in it.

    Every pair here is real: taken from a budget whose 49 distinct
    (bank name, resolved payee) pairs were replayed through the guard. The
    good ones score 100 by subset and must keep doing so; the bad ones score
    100 the same way and must never be reached.
    """

    GOOD = [
        ("Northwind Payserv", "NORTHWIND"),
        ("Honda Financial", "Honda"),
        ("Nordstrom Rack", "Nordstrom"),
        ("Quilt Corner Fabrics", "Quilt Corner"),
        ("Apple", "Apple Pay"),
        ("Hue Loco Hue L", "Hue Loco"),
    ]
    #: (raw bank name, the candidate string that scored 100 for it). The
    #: candidate is a payee's name or one of its `mapping_samples` — the
    #: interest charges matched the sample "Interest", not the payee name
    #: "Interest Payment", which scores only 71. Both routes are the same
    #: defect and the guard closes both, because it runs before either.
    BAD = [
        ("Payment", "Att Payment Jane Doe"),
        ("Payment", "Interest Payment"),
        ("Payment", "Payment Authorized Chewy.com FL"),
        ("Interest Charge", "Interest"),
    ]

    @pytest.mark.parametrize(("raw", "payee"), GOOD)
    def test_a_real_merchant_subset_still_scores_and_is_still_asked(
        self, raw: str, payee: str
    ) -> None:
        assert fuzz.token_set_ratio(similarity_key(raw), similarity_key(payee)) >= 80
        assert distinctive_key(raw) != ""

    @pytest.mark.parametrize(("raw", "candidate"), BAD)
    def test_a_banking_word_scores_just_as_high_and_is_never_asked(
        self, raw: str, candidate: str
    ) -> None:
        # A perfect score, on nothing. This is why raising the threshold could
        # not have fixed it and why the guard has to run before the scoring.
        assert fuzz.token_set_ratio(similarity_key(raw), similarity_key(candidate)) == 100
        assert distinctive_key(raw) == ""


class TestOverGenerality:
    """ "Not too general" is checkable, once there is something to check against.

    The merge dialog's whole job is one pattern for the names you picked. A
    pattern that also matches the rest of the register does that job and ruins
    the register, and until `avoid` existed nothing in the ranking could tell
    the difference.
    """

    NAMES = ["ACH DEPOSIT PAYROLL 88", "ACH DEPOSIT PAYROLL 99"]
    OTHERS = ["Amazon", "Aldi", "Apple"]

    def test_a_pattern_that_only_matches_the_chosen_names_wins(self):
        ranked = rank_match_patterns(
            ["^A", "^ACH DEPOSIT PAYROLL "], self.NAMES, 3, avoid=self.OTHERS
        )
        assert ranked[0] == "^ACH DEPOSIT PAYROLL "

    def test_coverage_still_outranks_tidiness(self):
        """A pattern that misses a name is worse than one that catches a
        stranger — the request was for a pattern covering all of them."""
        ranked = rank_match_patterns(["PAYROLL 88", "^A"], self.NAMES, 3, avoid=self.OTHERS)
        assert ranked[0] == "^A"

    def test_without_an_avoid_list_nothing_changes(self):
        assert rank_match_patterns(["^A"], self.NAMES, 3) == ["^A"]


class TestDerivedMatchPatterns:
    """The floor under a flaky model: patterns computed from the names."""

    def test_the_last_one_matches_every_name_by_construction(self):
        names = ["ACH DEPOSIT PAYROLL 88", "ACH DEPOSIT PAYROLL 99"]
        derived = derived_match_patterns(names)
        assert derived
        assert all(pattern_matches(derived[-1], name) for name in names)

    def test_it_offers_the_shared_stem_a_person_would_have_written(self):
        derived = derived_match_patterns(["ACH DEPOSIT PAYROLL 88", "ACH DEPOSIT PAYROLL 99"])
        assert derived[0] == r"^ACH\ DEPOSIT\ PAYROLL\ "

    def test_the_stem_stops_at_a_word_boundary(self):
        r"""Half a word is a worse pattern than the word before it: `^SQ \*BLUE`
        would claim a third merchant nobody asked about."""
        derived = derived_match_patterns(["SQ *BLUE BOTTLE", "SQ *BLUEBIRD"])
        assert derived[0] == r"^SQ\ \*"

    def test_names_sharing_nothing_still_get_a_working_pattern(self):
        names = ["Corner Grocer", "Harborstone Fuel"]
        derived = derived_match_patterns(names)
        # No stem worth offering, but the alternation still covers both.
        assert all(pattern_matches(derived[-1], name) for name in names)

    def test_regex_metacharacters_in_a_name_are_escaped(self):
        names = ["AMZN Mktp US*1A2B3", "AMZN Mktp US*9Z8Y7"]
        for pattern in derived_match_patterns(names):
            assert all(pattern_matches(pattern, name) for name in names)

    def test_one_name_ends_before_the_banks_noise(self):
        """One name shares its whole self with itself, so the stem used to be
        the full string — this posting and never the next."""
        assert derived_match_patterns(["AMZN Mktp US*1A2B3"])[0] == r"^AMZN\ Mktp\ US"
        assert derived_match_patterns(["Harborstone Fuel #4821"])[0] == r"^Harborstone\ Fuel\ "

    def test_one_name_with_no_noise_keeps_all_of_it(self):
        assert derived_match_patterns(["Corner Grocer"])[0] == r"^Corner\ Grocer"

    def test_one_name_that_is_all_noise_is_not_cut_to_nothing(self):
        derived = derived_match_patterns(["1-800-FLOWERS"])
        assert derived[0] == r"^1\-800\-FLOWERS"

    def test_a_code_several_names_agree_on_stays(self):
        """Agreeing on it is the evidence that it is part of the name."""
        derived = derived_match_patterns(["Depot 4410 Lumber", "Depot 4410 Garden"])
        assert derived[0] == r"^Depot\ 4410\ "

    def test_a_one_letter_stem_is_not_offered(self):
        """`^C` would match half the register."""
        derived = derived_match_patterns(["Costco 41", "Cvs 8812"])
        assert not any(p == r"^C" for p in derived)

    def test_no_names_no_patterns(self):
        assert derived_match_patterns([]) == []
        assert derived_match_patterns(["", "  "]) == []


class TestFutureVariants:
    """Next month's posting, made up from this month's: the noise changes and
    the merchant does not."""

    def test_a_reference_changes_digits_changes_shape_and_gains_a_tail(self):
        assert future_variants("Harborstone Fuel #4821") == [
            "Harborstone Fuel #5932",
            "Harborstone Fuel #7Q4Z9K1X",
            "Harborstone Fuel #4821 7Q4Z9K1X",
        ]

    def test_a_marker_mid_token_is_kept(self):
        assert future_variants("AMZN Mktp US*1A2B3")[:2] == [
            "AMZN Mktp US*2A3B4",
            "AMZN Mktp US*7Q4Z9K1X",
        ]

    def test_a_name_with_no_noise_only_gains_a_tail(self):
        assert future_variants("Corner Grocer") == ["Corner Grocer 7Q4Z9K1X"]

    def test_two_digits_are_a_name_not_a_reference(self):
        assert future_variants("Forever 21") == ["Forever 21 7Q4Z9K1X"]


@pytest.mark.parametrize(
    ("text", "account", "is_one"),
    [
        ("ONLINE PAYMENT THANK YOU", "Transfer : Sapphire Visa", True),
        ("ONLINE/MOBILE PAYMENT CONF#8812", None, True),
        ("TRANSFER TO SAVINGS", "Transfer : Cascade Point HYSA", True),
        ("LOAN PAYMENT", "Transfer : Harborstone", True),
        ("AUTOPAY 0071", None, True),
        # Somebody is named: agreement only when it is the other account.
        ("SAPPHIRE CARD ONLINE PAYMENT", "Transfer : Sapphire Visa", True),
        ("SAPPHIRE CARD ONLINE PAYMENT", "Transfer : Cascade Point HYSA", False),
        ("NORTHWIND ELECTRIC BILL PAYMENT", "Transfer : Cascade Point HYSA", False),
        ("ZELLE PAYMENT TO JANE DOE", "Transfer : Cascade Point HYSA", False),
        ("HARBORSTONE RENT PMT", None, False),
        # Sharing a generic word is not being named.
        ("NORTHWIND SAVINGS PAYMENT", "Transfer : Harborstone Savings", False),
        # Whole words: a merchant may contain one.
        ("TRANSFERWARE POTTERY", "Transfer : Sapphire Visa", False),
        ("HOME DEPOT 4410", "Transfer : Sapphire Visa", False),
        ("", None, False),
        (None, None, False),
    ],
)
def test_names_a_transfer(text: str | None, account: str | None, is_one: bool) -> None:
    assert names_a_transfer(text, account) is is_one
