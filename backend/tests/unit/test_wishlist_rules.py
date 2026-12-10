"""The wishlist's pure rules (`guide.wishlist`), one edge at a time."""

import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from uuid import UUID, uuid4

import pytest

from igab.domain.dates import first_check_on, next_check_on
from igab.guide.wishlist import (
    WISH_QUANTITY_MAX,
    CandidateInput,
    DotInput,
    FigureInput,
    ShareInput,
    SimilarInput,
    check_bought_on,
    check_bought_quantity,
    check_wanted_quantity,
    cooling_days_arg,
    cooling_length,
    cooling_state,
    cooling_until_for,
    dot_visible_to,
    ending_of,
    ending_preview,
    fill_from_page,
    from_same_vendor,
    is_cooling,
    line_total,
    link_error,
    mark_is_for,
    mark_reached,
    mark_state,
    outcome_of,
    price_now,
    priority_share,
    put_back_cooling,
    range_start,
    rank_purchase_candidates,
    report_series,
    similar_items,
    tags_named,
    waiting_now,
    wishlist_figures,
    words_error,
)

D = Decimal
TODAY = date(2026, 9, 15)
JANE = UUID("11111111-1111-1111-1111-111111111111")
SAM = UUID("22222222-2222-2222-2222-222222222222")
HOBBIES = uuid4()

COOLING_CASES = json.loads(
    (Path(__file__).resolve().parents[3] / "shared" / "cooling_cases.json").read_text()
)["cases"]


@pytest.mark.parametrize("case", COOLING_CASES, ids=[c["note"] for c in COOLING_CASES])
def test_a_cool_off_ends_where_the_form_says(case):
    """The same cases the add form's preview runs (`coolingEnds`)."""
    added = date.fromisoformat(case["added_on"])
    assert cooling_until_for(added, case["days"]).isoformat() == case["cooling_until"]


# ── cool-off ─────────────────────────────────────────────────────────────────


class TestCoolingOff:
    def test_it_is_over_on_its_end_date(self):
        assert is_cooling(TODAY + timedelta(days=1), TODAY)
        assert not is_cooling(TODAY, TODAY)
        assert not is_cooling(None, TODAY)

    def test_the_served_state(self):
        running = cooling_state(TODAY + timedelta(days=3), TODAY)
        assert (running.days_left, running.days_past) == (3, None)
        ended_today = cooling_state(TODAY, TODAY)
        assert (ended_today.days_left, ended_today.days_past) == (0, 0)
        ended = cooling_state(TODAY - timedelta(days=4), TODAY)
        assert (ended.days_left, ended.days_past) == (0, 4)
        none = cooling_state(None, TODAY)
        assert (none.until, none.days_left, none.days_past) == (None, 0, None)

    def test_days_count_from_the_day_it_was_added(self):
        assert cooling_until_for(date(2026, 9, 1), 14) == date(2026, 9, 15)
        assert cooling_until_for(date(2026, 9, 1), 0) == date(2026, 9, 1)

    @pytest.mark.parametrize("bad", ["1.5", -1, 366, "soon", True, float("inf")])
    def test_a_length_nobody_could_have_meant_is_refused(self, bad):
        with pytest.raises(ValueError):
            cooling_days_arg(bad)

    def test_blank_is_the_usual(self):
        assert cooling_days_arg(None) is None
        assert cooling_days_arg("") is None
        assert cooling_days_arg("0") == 0


class TestCoolingLength:
    def test_from_the_day_added_to_its_end(self):
        assert cooling_length(date(2026, 8, 1), date(2026, 8, 31)) == 30

    def test_an_end_before_it_was_added_is_zero_not_negative(self):
        assert cooling_length(date(2026, 8, 10), date(2026, 8, 1)) == 0

    def test_no_cool_off_has_no_length(self):
        assert cooling_length(date(2026, 8, 1), None) is None


class TestPutBack:
    def test_a_fresh_cool_off_of_its_stored_length(self):
        assert put_back_cooling(30, TODAY) == TODAY + timedelta(days=30)

    def test_a_zero_day_cool_off_puts_back_as_zero(self):
        """Ending today, so not cooling: put back is not a punishment."""
        until = put_back_cooling(0, TODAY)
        assert until == TODAY
        assert not is_cooling(until, TODAY)

    def test_an_item_that_never_had_one_gets_none(self):
        assert put_back_cooling(None, TODAY) is None

    def test_let_go_and_put_back_twice_keeps_the_same_length(self):
        """The length is stored, never read back off the dates: after the
        first put back the end counts from that day, not from the day the
        item was added, and a length recovered as `cooling_until - added_on`
        grew by the gap every round (10 days, then 30, then 60...)."""
        added = date(2026, 8, 1)
        stored = cooling_length(added, cooling_until_for(added, 10))
        assert stored == 10
        first = put_back_cooling(stored, date(2026, 8, 21))
        second = put_back_cooling(stored, date(2026, 9, 20))
        assert first == date(2026, 8, 31)
        assert second == date(2026, 9, 30)
        assert (second - date(2026, 9, 20)).days == (first - date(2026, 8, 21)).days == 10
        # What the old rule would have done on the second round.
        assert cooling_length(added, first) == 30


class TestBoughtOn:
    def test_today_yesterday_and_the_day_it_was_added_are_fine(self):
        added = date(2026, 9, 1)
        for on in (TODAY, TODAY - timedelta(days=1), added):
            check_bought_on(on, added, TODAY)

    def test_another_day_before_it_was_added_is_refused(self):
        with pytest.raises(ValueError, match="added on 2026-09-01"):
            check_bought_on(date(2026, 8, 31), date(2026, 9, 1), TODAY)

    def test_a_day_that_has_not_come_is_refused(self):
        with pytest.raises(ValueError, match="not come"):
            check_bought_on(TODAY + timedelta(days=1), date(2026, 9, 1), TODAY)


# ── priorities sharing an envelope ───────────────────────────────────────────


def _share(
    name,
    *,
    owner=JANE,
    priority=False,
    price="100",
    category=HOBBIES,
    status="wanted",
    added=date(2026, 9, 1),
):
    return ShareInput(
        id=uuid4(),
        name=name,
        status=status,
        is_priority=priority,
        category_id=category,
        price=D(price),
        owner_user_id=owner,
        added_on=added,
    )


class TestPriceNow:
    """One price now, everywhere: a card at the typed $300 beside "At your
    mark" for a $275 reading was the list contradicting itself."""

    def test_the_latest_price_seen_wins(self):
        assert price_now(D("300"), D("275"), "USD", "USD") == D("275.00")

    def test_nothing_seen_is_the_typed_price(self):
        assert price_now(D("300"), None, None, "USD") == D("300.00")

    def test_a_reading_that_named_no_currency_counts(self):
        assert price_now(D("300"), D("289.5"), None, "USD") == D("289.50")

    def test_a_reading_in_another_currency_is_not_this_budgets_money(self):
        assert price_now(D("300"), D("249"), "EUR", "USD") == D("300.00")

    def test_a_reading_above_the_typed_price_wins_too(self):
        assert price_now(D("649"), D("699"), "USD", "USD") == D("699.00")


class TestPriorityShare:
    def test_what_buying_this_first_would_leave(self):
        pin = _share("Trailhead Outfitters tent", priority=True, price="389")
        item = _share("Camp stove", price="119")
        share = priority_share(item, [pin, item], D("420"))
        assert share is not None
        assert (share.item_id, share.price, share.available, share.left_after) == (
            pin.id,
            D("389.00"),
            D("420.00"),
            D("301.00"),
        )

    def test_one_cent_short_is_negative_not_zero(self):
        pin = _share("Tent", priority=True)
        item = _share("Stove", price="420.01")
        share = priority_share(item, [pin, item], D("420"))
        assert share is not None and share.left_after == D("-0.01")

    def test_the_owners_own_priority_beats_the_households(self):
        household = _share("Household tent", owner=None, priority=True, added=date(2026, 1, 1))
        mine = _share("My tent", owner=JANE, priority=True, added=date(2026, 9, 1))
        item = _share("Stove", owner=JANE)
        share = priority_share(item, [household, mine, item], D("500"))
        assert share is not None and share.item_id == mine.id

    def test_the_households_beats_another_members(self):
        sams = _share("Sam's tent", owner=SAM, priority=True, added=date(2026, 1, 1))
        household = _share("Household tent", owner=None, priority=True, added=date(2026, 9, 1))
        item = _share("Stove", owner=JANE)
        share = priority_share(item, [sams, household, item], D("500"))
        assert share is not None and share.item_id == household.id

    def test_a_household_item_reads_the_households_priority_before_a_members(self):
        jane = _share("Jane's tent", owner=JANE, priority=True, added=date(2026, 1, 1))
        household = _share("Household tent", owner=None, priority=True, added=date(2026, 9, 1))
        item = _share("Stove", owner=None)
        share = priority_share(item, [jane, household, item], D("500"))
        assert share is not None and share.item_id == household.id

    def test_nothing_when_it_is_the_priority_or_shares_no_envelope(self):
        pin = _share("Tent", priority=True)
        assert priority_share(pin, [pin], D("500")) is None
        elsewhere = _share("Stove", category=uuid4())
        assert priority_share(elsewhere, [pin, elsewhere], D("500")) is None
        no_envelope = _share("Stove", category=None)
        assert priority_share(no_envelope, [pin, no_envelope], D("500")) is None

    def test_nothing_without_a_balance_to_read(self):
        pin = _share("Tent", priority=True)
        item = _share("Stove")
        assert priority_share(item, [pin, item], None) is None

    def test_an_ended_priority_or_item_shares_nothing(self):
        bought_pin = _share("Tent", priority=True, status="bought")
        item = _share("Stove")
        assert priority_share(item, [bought_pin, item], D("500")) is None
        pin = _share("Tent", priority=True)
        let_go = _share("Stove", status="let_go")
        assert priority_share(let_go, [pin, let_go], D("500")) is None


# ── price marks and the dot ──────────────────────────────────────────────────


class TestMarkReached:
    def test_at_exactly_the_value_is_reached(self):
        assert mark_reached(
            kind="at_or_under", value=D("80"), mark_from=None, price=D("80"), available=D("80")
        )

    def test_a_cent_over_the_value_is_not(self):
        assert not mark_reached(
            kind="at_or_under", value=D("80"), mark_from=None, price=D("80.01"), available=D("100")
        )

    def test_the_envelope_one_cent_short_is_not_reached(self):
        assert not mark_reached(
            kind="at_or_under", value=D("80"), mark_from=None, price=D("75"), available=D("74.99")
        )

    def test_a_percentage_drop_from_the_price_when_it_was_set(self):
        # 20% off 100 is 80: exactly there counts, a cent above does not.
        args = {"kind": "drop_pct", "value": D("20"), "mark_from": D("100"), "available": D("500")}
        assert mark_reached(price=D("80"), **args)
        assert not mark_reached(price=D("80.01"), **args)

    def test_no_envelope_no_mark(self):
        assert not mark_reached(
            kind="at_or_under", value=D("80"), mark_from=None, price=D("10"), available=None
        )

    def test_no_reading_no_mark(self):
        assert not mark_reached(
            kind="at_or_under", value=D("80"), mark_from=None, price=None, available=D("100")
        )

    def test_none_or_a_drop_with_nothing_to_drop_from(self):
        assert not mark_reached(
            kind="none", value=D("80"), mark_from=None, price=D("1"), available=D("100")
        )
        assert not mark_reached(
            kind="drop_pct", value=D("20"), mark_from=None, price=D("1"), available=D("100")
        )


AT = datetime(2026, 9, 14, 12, tzinfo=UTC)


def _state(readings, *, available=D("500"), status="wanted", kind="at_or_under", value=D("80")):
    """`readings` oldest first, as (days after AT, price); handed newest first."""
    newest_first = [(AT + timedelta(days=d), p) for d, p in reversed(readings)]
    return mark_state(
        status=status,
        kind=kind,
        value=value,
        mark_from=D("100"),
        readings=newest_first,
        available=available,
    )


class TestMarkState:
    def test_reached_by_the_first_of_the_latest_run_at_the_mark(self):
        """A daily check finding the same low price is the same news: the
        mark was reached by the first reading of the run, so a dot cleared by
        opening the item does not come back for it."""
        state = _state([(0, D("95")), (1, D("79")), (2, D("79")), (3, D("75"))])
        assert (state.reached, state.reached_at) == (True, AT + timedelta(days=1))

    def test_back_above_the_mark_then_down_again_is_new_news(self):
        state = _state([(0, D("79")), (1, D("90")), (2, D("80"))])
        assert state.reached_at == AT + timedelta(days=2)

    def test_the_latest_price_above_the_mark_is_not_reached(self):
        assert _state([(0, D("70")), (1, D("81"))]) == _state([])
        assert not _state([(0, D("70")), (1, D("81"))]).reached

    def test_a_reading_with_no_price_neither_breaks_nor_joins_the_run(self):
        state = _state([(0, D("79")), (1, None), (2, D("78"))])
        assert state.reached_at == AT

    def test_the_envelope_must_hold_the_price(self):
        assert not _state([(0, D("75"))], available=D("74.99")).reached
        assert _state([(0, D("75"))], available=D("75")).reached

    def test_only_an_item_still_wanted(self):
        assert not _state([(0, D("10"))], status="bought").reached
        assert not _state([(0, D("10"))], status="let_go").reached

    def test_no_mark_or_no_reading(self):
        assert not _state([(0, D("10"))], kind="none").reached
        assert not _state([]).reached

    def test_a_percent_mark_counts_from_where_it_was_set(self):
        # Down 20% from 100: 80 reaches it, 80.01 does not.
        assert _state([(0, D("80"))], kind="drop_pct", value=D("20")).reached
        assert not _state([(0, D("80.01"))], kind="drop_pct", value=D("20")).reached


class TestWhoseMarkItIs:
    def test_the_owner_and_for_a_household_item_everyone(self):
        assert mark_is_for(JANE, JANE)
        assert not mark_is_for(SAM, JANE)
        assert mark_is_for(SAM, None) and mark_is_for(JANE, None)

    def test_nobody_when_nobody_is_looking(self):
        assert not mark_is_for(None, None)
        assert not mark_is_for(None, JANE)


class TestTheSchedule:
    @pytest.mark.parametrize(
        ("cadence", "on", "next_on"),
        [
            ("daily", date(2026, 12, 31), date(2027, 1, 1)),
            ("weekly", date(2026, 12, 28), date(2027, 1, 4)),
            ("monthly", date(2026, 12, 6), date(2027, 1, 6)),
            # The same day next month, clamped to the month's length.
            ("monthly", date(2027, 1, 31), date(2027, 2, 28)),
            ("monthly", date(2028, 1, 31), date(2028, 2, 29)),
            ("monthly", date(2026, 3, 31), date(2026, 4, 30)),
            ("off", date(2026, 12, 6), None),
        ],
    )
    def test_the_next_check_counts_from_the_day_it_ran(self, cadence, on, next_on):
        assert next_check_on(cadence, on) == next_on

    @pytest.mark.parametrize("cadence", ["daily", "weekly", "monthly"])
    def test_a_cadence_just_set_is_first_due_tomorrow(self, cadence):
        """Never today: saving the form must not send a request to a shop.
        Check now is there for a reading this minute."""
        assert first_check_on(cadence, date(2026, 12, 31)) == date(2027, 1, 1)

    def test_off_is_never_due(self):
        assert first_check_on("off", TODAY) is None


def _dot(owner, *, reached=True, noticed=None, status="wanted"):
    return DotInput(
        status=status, owner_user_id=owner, reached=reached, reached_at=AT, seen_at=noticed
    )


class TestTheDot:
    def test_the_owner_sees_it_and_nobody_else(self):
        assert dot_visible_to(JANE, [_dot(JANE)])
        assert not dot_visible_to(SAM, [_dot(JANE)])

    def test_a_household_item_is_every_members(self):
        assert dot_visible_to(JANE, [_dot(None)])
        assert dot_visible_to(SAM, [_dot(None)])

    def test_opening_it_clears_the_dot_until_a_later_reading(self):
        assert not dot_visible_to(JANE, [_dot(JANE, noticed=AT + timedelta(minutes=1))])
        assert dot_visible_to(JANE, [_dot(JANE, noticed=AT - timedelta(days=1))])

    def test_unreached_or_ended_items_never_show_it(self):
        assert not dot_visible_to(JANE, [_dot(JANE, reached=False)])
        assert not dot_visible_to(JANE, [_dot(JANE, status="bought")])

    def test_never_opened_shows_it(self):
        assert dot_visible_to(JANE, [_dot(JANE, noticed=None)])

    def test_one_of_several_is_enough(self):
        assert dot_visible_to(
            SAM, [_dot(JANE), _dot(SAM, reached=False), _dot(None, noticed=AT - timedelta(1))]
        )
        assert not dot_visible_to(SAM, [_dot(JANE), _dot(SAM, reached=False)])


# ── similar items ────────────────────────────────────────────────────────────


def _similar(name, *, vendor=None, link=None, status="wanted"):
    return SimilarInput(id=uuid4(), name=name, vendor=vendor, link_key=link, status=status)


class TestSimilarItems:
    def test_the_same_link_whatever_the_name(self):
        other = _similar("Something else entirely", link="trailhead.example/tent-2p")
        found = similar_items(
            name="Tent", vendor=None, link_key="trailhead.example/tent-2p", items=[other]
        )
        assert [(m.id, m.reason) for m in found] == [(other.id, "link")]

    def test_a_close_name(self):
        other = _similar("Trailhead two-person tent")
        found = similar_items(
            name="Trailhead two person tent", vendor=None, link_key=None, items=[other]
        )
        assert [m.reason for m in found] == ["name"]

    def test_unrelated_names_are_not_offered(self):
        found = similar_items(
            name="Camp stove", vendor=None, link_key=None, items=[_similar("Bytewise headphones")]
        )
        assert found == []

    def test_ended_items_and_the_one_being_edited_are_left_out(self):
        bought = _similar("Tent", status="bought")
        itself = _similar("Tent")
        found = similar_items(
            name="Tent", vendor=None, link_key=None, items=[bought, itself], exclude=itself.id
        )
        assert found == []

    def test_link_matches_come_first(self):
        by_name = _similar("Tent")
        by_link = _similar("Shelter", link="x.example/a")
        found = similar_items(
            name="Tent", vendor=None, link_key="x.example/a", items=[by_name, by_link]
        )
        assert [m.id for m in found] == [by_link.id, by_name.id]


class TestTagsNamed:
    """Tags given in words, by the chat or an MCP caller."""

    OUTDOORS = uuid4()
    KITCHEN = uuid4()
    TAGS = [(OUTDOORS, "Outdoors"), (KITCHEN, "Kitchen")]

    def test_matched_by_name_case_and_spaces_ignored(self):
        named = tags_named(["  outdoors ", "KITCHEN"], self.TAGS)
        assert named.ids == [self.OUTDOORS, self.KITCHEN]
        # The household's spelling, not the caller's.
        assert named.names == ["Outdoors", "Kitchen"]
        assert named.unknown == []

    def test_an_unknown_name_is_left_off_and_reported_never_made(self):
        named = tags_named(["Outdoors", "Camping"], self.TAGS)
        assert named.ids == [self.OUTDOORS]
        assert named.unknown == ["Camping"]

    def test_blank_and_repeated_names_are_dropped(self):
        named = tags_named(["", None, "Outdoors", "outdoors", "  "], self.TAGS)
        assert named.ids == [self.OUTDOORS] and named.unknown == []

    def test_nothing_asked_is_nothing(self):
        assert tags_named([], self.TAGS).ids == []


class TestWordsError:
    """What an item asked for in words is refused for, never cut to fit."""

    def test_a_good_item_has_none(self):
        assert words_error(name="Camping stove", vendor="Trailhead", wait_reason="Not yet") is None

    @pytest.mark.parametrize(
        ("words", "said"),
        [
            ({"name": "  "}, "Name the thing"),
            ({"name": "x" * 201}, "That name is too long"),
            ({"name": "Stove", "vendor": "v" * 121}, "Keep the vendor under 120"),
            ({"name": "Stove", "wait_reason": "r" * 501}, "Keep the reason under 500"),
            ({"name": "Stove", "url": "https://a.example/" + "p" * 2000}, "Keep the link under"),
            ({"name": "Stove", "notes": "n" * 5001}, "Keep the description under 5000"),
        ],
    )
    def test_too_long_is_refused(self, words, said):
        assert said in (words_error(**words) or "")

    def test_notes_joined_from_a_project_still_save(self):
        # The rebuild appended a project's notes (2000 at most) to its items'
        # own (2000 at most); with a 2000 cap every save of such an item was
        # refused, since the form always sends the notes.
        merged = "n" * 2000 + "\n\n" + "p" * 2000
        assert words_error(name="Stove", notes=merged) is None

    def test_exactly_at_the_limit_is_fine(self):
        assert words_error(name="x" * 200, vendor="v" * 120, notes="n" * 2000) is None


class TestAWishsLink:
    """A wish keeps a web address or none (`link_error`): the list opens it
    and the price watch reads it. The form, the chat and the MCP all meet
    this one rule."""

    @pytest.mark.parametrize(
        "url", [None, "", "   ", "https://trailhead.example/tent", "http://trailhead.example/"]
    )
    def test_a_web_address_or_none_is_kept(self, url):
        assert link_error(url) is None

    @pytest.mark.parametrize(
        "url",
        [
            "javascript:alert(1)",
            "ftp://files.example/tent.pdf",
            "data:text/html,hi",
            "trailhead.example/tent",
            "https://",
        ],
        ids=["javascript", "ftp", "data", "no-scheme", "no-host"],
    )
    def test_anything_else_is_refused(self, url):
        assert "web address" in (link_error(url) or "")
        assert "web address" in (words_error(name="Tent", url=url) or "")


class TestFromSameVendor:
    """ "You already have two Trailhead things": the chat names them beside
    the similar ones. Not a likeness, so the add form never asks about it."""

    def test_wanted_items_from_the_vendor_whatever_the_names(self):
        tent = _similar("Ultralight tent, 2-person", vendor="Trailhead Outfitters")
        poles = _similar("Trekking poles", vendor=" trailhead outfitters ")
        other = _similar("Desk lamp", vendor="Brightwell")
        bought = _similar("Headlamp", vendor="Trailhead Outfitters", status="bought")
        found = from_same_vendor("Trailhead Outfitters", [tent, poles, other, bought])
        assert found == [tent.id, poles.id]

    def test_no_vendor_names_nothing(self):
        tent = _similar("Tent", vendor=None)
        assert from_same_vendor(None, [tent]) == []
        assert from_same_vendor("  ", [tent]) == []


# ── figures and the report ───────────────────────────────────────────────────


def _fig(
    name,
    status,
    *,
    price="100",
    paid=None,
    owner=JANE,
    added=date(2026, 6, 1),
    cooling=date(2026, 7, 1),
    bought=None,
    let_go=None,
    reason=None,
):
    return FigureInput(
        id=uuid4(),
        name=name,
        status=status,
        price=D(price),
        paid=None if paid is None else D(paid),
        owner_user_id=owner,
        added_on=added,
        cooling_until=cooling,
        bought_on=bought,
        let_go_on=let_go,
        let_go_reason=reason,
    )


class TestRange:
    def test_year_is_the_calendar_year_of_the_readers_today(self):
        """ "This year · Jan 1 – today": not a rolling twelve months."""
        assert range_start("year", TODAY) == date(2026, 1, 1)

    def test_on_new_years_day_the_year_is_one_day_long(self):
        assert range_start("year", date(2027, 1, 1)) == date(2027, 1, 1)

    def test_all_has_no_start(self):
        assert range_start("all", TODAY) is None


class TestEnding:
    """What a History row says about one item, counted as the figures count
    it: days from adding, and how far either side of the cool-off's end."""

    def test_a_wanted_item_has_not_ended(self):
        assert ending_of(_fig("Still", "wanted")) is None

    def test_bought_after_the_cool_off_says_how_far_past(self):
        e = ending_of(_fig("Jacket", "bought", bought=date(2026, 7, 15)))
        assert e is not None
        assert (e.on, e.days, e.vs_cooling, e.waited_out) == (date(2026, 7, 15), 44, 14, True)

    def test_bought_early_says_how_early(self):
        e = ending_of(_fig("Headphones", "bought", bought=date(2026, 6, 25)))
        assert e is not None
        assert (e.days, e.vs_cooling, e.waited_out) == (24, -6, False)

    def test_on_the_last_day_is_zero_and_waited(self):
        e = ending_of(_fig("Lamp", "bought", bought=date(2026, 7, 1)))
        assert e is not None
        assert (e.vs_cooling, e.waited_out) == (0, True)

    def test_let_go_counts_the_same_way(self):
        e = ending_of(_fig("Kayak", "let_go", let_go=date(2026, 6, 13)))
        assert e is not None
        assert (e.days, e.vs_cooling, e.waited_out) == (12, -18, False)

    def test_no_cool_off_has_nothing_to_compare(self):
        e = ending_of(_fig("Pan", "bought", cooling=None, bought=date(2026, 6, 3)))
        assert e is not None
        assert (e.days, e.vs_cooling, e.waited_out) == (2, None, True)

    def test_an_old_row_with_no_date_has_no_days(self):
        e = ending_of(_fig("Old", "bought", bought=None))
        assert e is not None
        assert (e.on, e.days, e.vs_cooling) == (None, None, None)

    def test_the_figures_count_the_rows_days(self):
        """The shortest and longest are the rows' own `days`."""
        items = [
            _fig("A", "bought", bought=date(2026, 6, 11)),
            _fig("B", "bought", bought=date(2026, 7, 31)),
        ]
        f = wishlist_figures(items, "year", TODAY)
        days = sorted(e.days for e in map(ending_of, items) if e and e.days is not None)
        assert f.shortest is not None and f.longest is not None
        assert [f.shortest.days, f.longest.days] == days


class TestFigures:
    def test_bought_after_the_cool_off_out_of_all_bought(self):
        items = [
            _fig("Waited", "bought", bought=date(2026, 7, 1)),  # on the end date: waited
            _fig("Rushed", "bought", bought=date(2026, 6, 20)),
            _fig("Still", "wanted"),
        ]
        f = wishlist_figures(items, "year", TODAY)
        assert (f.bought_after_cooling, f.bought_count) == (1, 2)

    def test_days_to_buy(self):
        items = [
            _fig("Ten", "bought", added=date(2026, 6, 1), bought=date(2026, 6, 11)),
            _fig("Thirty", "bought", added=date(2026, 6, 1), bought=date(2026, 7, 1)),
            _fig("Same day", "bought", added=date(2026, 6, 1), bought=date(2026, 6, 1)),
        ]
        f = wishlist_figures(items, "year", TODAY)
        assert f.shortest is not None and (f.shortest.name, f.shortest.days) == ("Same day", 0)
        assert f.longest is not None and (f.longest.name, f.longest.days) == ("Thirty", 30)
        assert f.average_days == 13

    def test_nothing_bought_has_no_days_not_zero_days(self):
        f = wishlist_figures([_fig("Still", "wanted")], "year", TODAY)
        assert (f.shortest, f.average_days, f.longest, f.bought_count) == (None, None, None, 0)

    def test_let_go_is_what_it_would_have_cost(self):
        items = [
            _fig("Kayak", "let_go", price="600", let_go=date(2026, 8, 1)),
            _fig("Drone", "let_go", price="399.99", let_go=date(2026, 6, 15)),  # during
        ]
        f = wishlist_figures(items, "year", TODAY)
        assert (f.not_spent_total, f.let_go_count, f.let_go_during_cooling) == (
            D("999.99"),
            2,
            1,
        )

    def test_paid_left_blank_still_counts_as_bought(self):
        """`paid` is what was said, never a guess: blank is not zero and not
        the price, and the item is bought all the same."""
        item = _fig("Lamp", "bought", bought=date(2026, 7, 2), paid=None)
        assert wishlist_figures([item], "year", TODAY).bought_count == 1
        assert item.paid is None

    def test_last_december_is_left_out_of_year_but_not_all(self):
        """Even though it is within twelve months of the reader's today."""
        old = _fig(
            "Old", "let_go", added=date(2025, 11, 1), cooling=None, let_go=date(2025, 12, 31)
        )
        assert wishlist_figures([old], "year", TODAY).let_go_count == 0
        assert wishlist_figures([old], "all", TODAY).let_go_count == 1

    def test_new_years_day_counts_in_year(self):
        jan = _fig("Jan", "let_go", added=date(2025, 11, 1), cooling=None, let_go=date(2026, 1, 1))
        assert wishlist_figures([jan], "year", TODAY).let_go_count == 1

    def test_an_ending_after_the_readers_today_has_not_happened_yet(self):
        later = _fig("Later", "let_go", let_go=TODAY + timedelta(days=1))
        assert wishlist_figures([later], "all", TODAY).let_go_count == 0

    def test_zero_price_let_go_counts_and_adds_nothing(self):
        f = wishlist_figures(
            [_fig("Free", "let_go", price="0", let_go=date(2026, 8, 1))], "year", TODAY
        )
        assert (f.let_go_count, f.not_spent_total) == (1, D("0"))


class TestWaitingAndSpent:
    def test_still_waiting_counts_today_whatever_the_window(self):
        items = [
            _fig("Cooling", "wanted", price="389", cooling=TODAY + timedelta(days=12)),
            _fig("Past", "wanted", price="119", cooling=TODAY - timedelta(days=5)),
            _fig("Ends today", "wanted", price="40", cooling=TODAY),
            _fig("No cool-off", "wanted", price="10.5", cooling=None),
            _fig("Gone", "let_go", price="500", let_go=date(2026, 8, 1)),
        ]
        for window in ("year", "all"):
            w = wishlist_figures(items, window, TODAY).waiting
            assert (w.count, w.total, w.cooling, w.past_cooling) == (4, D("558.50"), 1, 2)

    def test_nothing_wanted_is_zeros(self):
        w = waiting_now([], TODAY)
        assert (w.count, w.total, w.cooling, w.past_cooling) == (0, D("0"), 0, 0)

    def test_spent_is_what_was_paid_else_the_price(self):
        items = [
            _fig("Paid less", "bought", price="300", paid="249.99", bought=date(2026, 7, 2)),
            _fig("Not said", "bought", price="120", paid=None, bought=date(2026, 7, 3)),
            _fig("Free", "bought", price="80", paid="0", bought=date(2026, 7, 4)),
        ]
        assert wishlist_figures(items, "year", TODAY).bought_total == D("369.99")

    def test_nothing_bought_spent_nothing(self):
        assert wishlist_figures([], "year", TODAY).bought_total == D("0")


class TestReportSeries:
    def test_each_month_names_what_was_let_go_in_it(self):
        items = [
            _fig("Kayak", "let_go", price="600", let_go=date(2026, 7, 20)),
            _fig("Drone", "let_go", price="399", let_go=date(2026, 7, 3)),
            _fig("Lamp", "let_go", price="45", let_go=date(2026, 9, 1)),
        ]
        series = report_series(items, "year", TODAY)
        by_month = {p.month: [(i.name, i.price) for i in p.let_go] for p in series.cumulative}
        assert by_month[date(2026, 7, 1)] == [("Drone", D("399.00")), ("Kayak", D("600.00"))]
        assert by_month[date(2026, 8, 1)] == []
        assert by_month[date(2026, 9, 1)] == [("Lamp", D("45.00"))]

    def test_each_let_go_row_says_whether_it_waited(self):
        items = [
            _fig("During", "let_go", let_go=date(2026, 6, 10)),
            _fig("After", "let_go", let_go=date(2026, 7, 10)),
            _fig("No cool-off", "let_go", cooling=None, let_go=date(2026, 6, 2)),
        ]
        rows = {r.name: r.waited_out for r in report_series(items, "year", TODAY).let_go}
        assert rows == {"During": False, "After": True, "No cool-off": True}

    def test_cumulative_runs_a_point_per_month(self):
        items = [
            _fig("A", "let_go", price="100", let_go=date(2026, 7, 3)),
            _fig("B", "let_go", price="50", let_go=date(2026, 9, 1)),
        ]
        series = report_series(items, "all", TODAY)
        assert [(p.month, p.amount, p.cumulative) for p in series.cumulative] == [
            (date(2026, 7, 1), D("100.00"), D("100.00")),
            (date(2026, 8, 1), D("0.00"), D("100.00")),
            (date(2026, 9, 1), D("50.00"), D("150.00")),
        ]

    def test_year_runs_from_january_and_leaves_last_year_out(self):
        items = [
            _fig(
                "Last year",
                "let_go",
                price="70",
                added=date(2025, 11, 1),
                let_go=date(2025, 12, 20),
            ),
            _fig("A", "let_go", price="100", let_go=date(2026, 7, 3)),
        ]
        series = report_series(items, "year", TODAY)
        assert [p.month for p in series.cumulative] == [date(2026, m, 1) for m in range(1, 10)]
        assert series.cumulative[-1].cumulative == D("100.00")
        assert [r.name for r in series.let_go] == ["A"]

    def test_all_with_nothing_let_go_has_no_points(self):
        assert report_series([_fig("A", "wanted")], "all", TODAY).cumulative == []

    def test_let_go_newest_first_with_reasons_and_by_whose(self):
        items = [
            _fig("A", "let_go", price="100", let_go=date(2026, 7, 3), reason="Had one"),
            _fig("B", "let_go", price="300", let_go=date(2026, 9, 1), owner=SAM),
            _fig("C", "let_go", price="50", let_go=date(2026, 8, 1), owner=None),
        ]
        series = report_series(items, "year", TODAY)
        assert [(r.name, r.reason) for r in series.let_go] == [
            ("B", None),
            ("C", None),
            ("A", "Had one"),
        ]
        assert [(w.owner_user_id, w.total, w.count) for w in series.by_whose] == [
            (SAM, D("300.00"), 1),
            (JANE, D("100.00"), 1),
            (None, D("50.00"), 1),
        ]

    def test_every_outcome_is_counted_zeros_included(self):
        items = [
            _fig("Waited", "bought", bought=date(2026, 7, 1)),
            _fig("Rushed", "let_go", let_go=date(2026, 6, 2)),
            _fig("Cooling", "wanted", cooling=TODAY + timedelta(days=1)),
            _fig("Ready", "wanted", cooling=TODAY),
        ]
        assert dict(report_series(items, "year", TODAY).outcomes) == {
            "bought_after_cooling": 1,
            "bought_during_cooling": 0,
            "let_go_after_cooling": 0,
            "let_go_during_cooling": 1,
            "still_cooling": 1,
            "still_wanted": 1,
        }

    def test_an_item_with_no_cool_off_counts_as_having_waited(self):
        assert outcome_of(_fig("X", "bought", cooling=None, bought=TODAY), TODAY) == (
            "bought_after_cooling"
        )


class TestEndingPreview:
    """What the Bought and Let go dialogs say before anything is marked:
    the canvas's "Waited out, 5 days past" and "That makes 8 of 9"."""

    POLES = dict(added=date(2026, 10, 31), cooling=date(2026, 11, 30))
    DEC_5 = date(2026, 12, 5)

    def _list(self):
        poles = _fig("Trekking poles", "wanted", price="119", **self.POLES)
        earlier = [_fig(f"Bought {n}", "bought", bought=date(2026, 8, n)) for n in range(1, 8)] + [
            _fig("Rushed", "bought", bought=date(2026, 6, 20))
        ]
        let_go = [_fig("Kayak", "let_go", price="812", let_go=date(2026, 7, 2))]
        return poles, [poles, *earlier, *let_go]

    def test_bought_today_after_the_cool_off(self):
        poles, items = self._list()
        p = ending_preview(
            poles, items, outcome="bought", on=self.DEC_5, window="year", today=self.DEC_5
        )
        assert (p.ending.days, p.ending.vs_cooling, p.ending.waited_out) == (35, 5, True)
        assert (p.figures.bought_after_cooling, p.figures.bought_count) == (8, 9)
        assert p.in_window

    def test_another_day_before_the_cool_off_ended(self):
        poles, items = self._list()
        p = ending_preview(
            poles, items, outcome="bought", on=date(2026, 11, 22), window="year", today=self.DEC_5
        )
        assert (p.ending.vs_cooling, p.ending.waited_out) == (-8, False)
        assert (p.figures.bought_after_cooling, p.figures.bought_count) == (7, 9)

    def test_the_last_day_of_the_cool_off_counts_as_waited(self):
        poles, items = self._list()
        p = ending_preview(
            poles, items, outcome="bought", on=date(2026, 11, 30), window="year", today=self.DEC_5
        )
        assert (p.ending.vs_cooling, p.ending.waited_out) == (0, True)

    def test_a_day_before_it_was_added_is_refused(self):
        poles, items = self._list()
        with pytest.raises(ValueError, match="added on 2026-10-31"):
            ending_preview(
                poles,
                items,
                outcome="bought",
                on=date(2026, 10, 30),
                window="year",
                today=self.DEC_5,
            )

    def test_a_day_still_to_come_is_refused(self):
        poles, items = self._list()
        with pytest.raises(ValueError, match="not come"):
            ending_preview(
                poles,
                items,
                outcome="bought",
                on=date(2026, 12, 6),
                window="year",
                today=self.DEC_5,
            )

    def test_let_go_adds_its_price_to_not_spent(self):
        poles, items = self._list()
        p = ending_preview(
            poles, items, outcome="let_go", on=self.DEC_5, window="year", today=self.DEC_5
        )
        assert p.ending.days == 35
        assert (p.figures.not_spent_total, p.figures.let_go_count) == (D("931.00"), 2)

    def test_last_year_is_outside_this_years_figures(self):
        poles = _fig("Lamp", "wanted", added=date(2025, 12, 1), cooling=date(2025, 12, 20))
        p = ending_preview(
            poles,
            [poles],
            outcome="bought",
            on=date(2025, 12, 28),
            window="year",
            today=date(2026, 1, 3),
        )
        assert not p.in_window
        assert p.figures.bought_count == 0

    def test_an_item_already_ended_has_nothing_to_preview(self):
        done = _fig("Done", "bought", bought=date(2026, 8, 1))
        with pytest.raises(ValueError):
            ending_preview(done, [done], outcome="bought", on=TODAY, window="year", today=TODAY)

    def test_nothing_is_changed(self):
        poles, items = self._list()
        ending_preview(
            poles, items, outcome="let_go", on=self.DEC_5, window="year", today=self.DEC_5
        )
        assert poles.status == "wanted" and items[0] is poles


class TestFillFromPage:
    PAGE = {
        "url": "https://www.trailhead.example/tents/ul-3p",
        "title": "Ultralight tent, 3-person",
        "site": "Trailhead Outfitters",
        "price": 449.0,
        "currency": "USD",
        "image": "https://cdn.trailhead.example/ul-3p.jpg",
    }

    def test_the_fields_a_product_page_offers(self):
        f = fill_from_page(self.PAGE, "USD")
        assert (f.title, f.vendor, f.price, f.currency, f.image_url) == (
            "Ultralight tent, 3-person",
            "Trailhead Outfitters",
            D("449.00"),
            "USD",
            "https://cdn.trailhead.example/ul-3p.jpg",
        )
        assert not f.price_left_out

    def test_a_page_with_no_site_name_gives_its_host(self):
        f = fill_from_page({**self.PAGE, "site": None}, "USD")
        assert f.vendor == "trailhead.example"

    def test_a_price_in_another_currency_is_left_out(self):
        f = fill_from_page({**self.PAGE, "currency": "EUR"}, "USD")
        assert (f.price, f.currency, f.price_left_out) == (None, "EUR", True)

    def test_a_price_with_no_currency_is_taken_as_the_budgets(self):
        f = fill_from_page({**self.PAGE, "currency": None}, "USD")
        assert (f.price, f.price_left_out) == (D("449.00"), False)

    def test_a_page_without_a_price_or_picture(self):
        f = fill_from_page({"url": self.PAGE["url"], "title": "Tent"}, "USD")
        assert (f.price, f.image_url, f.price_left_out) == (None, None, False)

    def test_a_long_title_is_cut_to_the_name_limit(self):
        f = fill_from_page({**self.PAGE, "title": "x" * 500}, "USD")
        assert f.title is not None and len(f.title) == 200


# ── how many, and the register link ──────────────────────────────────────────


class TestLineTotal:
    def test_multiplies_out_to_the_cent(self):
        assert line_total(Decimal("14.333"), 3) == Decimal("43.00")

    def test_one_is_the_price(self):
        assert line_total(Decimal("59.50"), 1) == Decimal("59.50")

    def test_zero_price_is_zero(self):
        assert line_total(Decimal("0"), 4) == Decimal("0.00")

    def test_half_cents_round_to_even(self):
        """$0.125 × 1 and $0.135 × 1: banker's rounding, as `quantize_cents`."""
        assert line_total(Decimal("0.125"), 1) == Decimal("0.12")
        assert line_total(Decimal("0.135"), 1) == Decimal("0.14")

    def test_multiplies_before_rounding(self):
        """Three at $0.335 is $1.005 → $1.00, not 3 × $0.34 = $1.02."""
        assert line_total(Decimal("0.335"), 3) == Decimal("1.00")


class TestWantedQuantity:
    def test_not_said_is_one(self):
        assert check_wanted_quantity(None) == 1

    def test_the_limit_itself_is_allowed(self):
        assert check_wanted_quantity(WISH_QUANTITY_MAX) == WISH_QUANTITY_MAX

    def test_none_is_refused(self):
        with pytest.raises(ValueError, match="At least one"):
            check_wanted_quantity(0)

    def test_past_the_limit_is_refused(self):
        """The service had no upper bound; only the schema had one, so chat
        and MCP could ask for any number."""
        with pytest.raises(ValueError, match=f"At most {WISH_QUANTITY_MAX}"):
            check_wanted_quantity(WISH_QUANTITY_MAX + 1)


class TestMarkCoversEveryOne:
    """Hobbies holds $50; the mark is $14 or under."""

    def _reached(self, quantity: int, available: str = "50") -> bool:
        return mark_reached(
            kind="at_or_under",
            value=Decimal("14"),
            mark_from=None,
            price=Decimal("14"),
            available=Decimal(available),
            quantity=quantity,
        )

    def test_three_fit(self):
        assert self._reached(3)

    def test_four_do_not_though_each_is_at_the_mark(self):
        assert not self._reached(4)

    def test_exactly_enough_is_enough(self):
        assert self._reached(3, available="42")

    def test_a_cent_short_is_short(self):
        assert not self._reached(3, available="41.99")


class TestBoughtQuantity:
    def test_not_said_is_all_of_them(self):
        assert check_bought_quantity(None, 3) == 3

    def test_some(self):
        assert check_bought_quantity(2, 3) == 2

    def test_more_than_wanted_is_refused_not_clamped(self):
        with pytest.raises(ValueError, match="Only 3 are still wanted"):
            check_bought_quantity(4, 3)

    def test_one_wanted_reads_singular(self):
        with pytest.raises(ValueError, match="Only 1 is still wanted"):
            check_bought_quantity(2, 1)

    def test_none_bought_is_refused(self):
        with pytest.raises(ValueError):
            check_bought_quantity(0, 3)


class TestPurchaseCandidates:
    ON = date(2026, 9, 15)

    def _row(self, amount: str, days: int, payee: str | None) -> CandidateInput:
        return CandidateInput(
            id=uuid4(), on=self.ON + timedelta(days=days), amount=Decimal(amount), payee=payee
        )

    def test_amount_and_vendor_together_win(self):
        right = self._row("28", -1, "Trailhead Outfitters")
        wrong_payee = self._row("28", -1, "Northwind Grocer")
        wrong_amount = self._row("61.40", -1, "Trailhead Outfitters")
        ranked = rank_purchase_candidates(
            [wrong_payee, wrong_amount, right],
            on=self.ON,
            expected=Decimal("28"),
            vendor="Trailhead Outfitters",
        )
        assert ranked[0] == right.id

    def test_outside_the_week_is_never_suggested(self):
        late = self._row("28", 8, "Trailhead Outfitters")
        edge = self._row("28", 7, "Trailhead Outfitters")
        ranked = rank_purchase_candidates(
            [late, edge], on=self.ON, expected=Decimal("28"), vendor="Trailhead Outfitters"
        )
        assert ranked == [edge.id]

    def test_with_no_vendor_the_amount_decides(self):
        close = self._row("27.50", 0, "Northwind Grocer")
        far = self._row("90", 0, "Trailhead Outfitters")
        ranked = rank_purchase_candidates(
            [far, close], on=self.ON, expected=Decimal("28"), vendor=None
        )
        assert ranked == [close.id, far.id]

    def test_a_tie_goes_to_the_nearer_day(self):
        near = self._row("28", -1, None)
        far = self._row("28", -5, None)
        ranked = rank_purchase_candidates(
            [far, near], on=self.ON, expected=Decimal("28"), vendor=None
        )
        assert ranked == [near.id, far.id]

    def test_it_lists_at_most_the_limit(self):
        rows = [self._row("28", 0, None) for _ in range(9)]
        assert (
            len(rank_purchase_candidates(rows, on=self.ON, expected=Decimal("28"), vendor=None))
            == 5
        )
