"""The request window, and the 2,247-day request that provoked it."""

from datetime import UTC, date, datetime, timedelta

from igab.domain.sync_window import (
    SIMPLEFIN_MAX_WINDOW_DAYS,
    SYNC_OVERLAP_DAYS,
    accounts_behind_lapse,
    backfill_windows,
    held_by_lapse,
    judged_from,
    live_window,
    window_anchor,
)

NOW = datetime(2026, 9, 16, 1, 0, tzinfo=UTC)


class TestLiveWindow:
    def test_six_years_of_history_does_not_widen_the_window(self):
        """The regression: a YNAB backfill moved the oldest cleared row to
        2020 and every sync then asked for 2,247 days. The window now follows
        the last sync, and history has no say in it at all."""
        window = live_window(
            now=NOW, last_sync_at=NOW - timedelta(days=1), first_sync=False, oldest_open_hold=None
        )
        assert (NOW - window.start).days <= SYNC_OVERLAP_DAYS + 1
        assert window.end is None

    def test_never_exceeds_the_bridge_cap(self):
        for days_since_sync in (0, 1, 30, 89, 90, 365, 2247):
            window = live_window(
                now=NOW,
                last_sync_at=NOW - timedelta(days=days_since_sync),
                first_sync=False,
                oldest_open_hold=None,
            )
            assert (NOW - window.start).days <= SIMPLEFIN_MAX_WINDOW_DAYS, days_since_sync

    def test_a_dormant_connection_is_floored_not_widened(self):
        window = live_window(
            now=NOW, last_sync_at=NOW - timedelta(days=400), first_sync=False, oldest_open_hold=None
        )
        assert window.start == NOW - timedelta(days=SIMPLEFIN_MAX_WINDOW_DAYS)

    def test_first_sync_takes_the_full_cap(self):
        window = live_window(now=NOW, last_sync_at=None, first_sync=True, oldest_open_hold=None)
        assert window.start == NOW - timedelta(days=SIMPLEFIN_MAX_WINDOW_DAYS)

    def test_never_synced_takes_the_full_cap(self):
        """No `last_sync_at` to anchor to, even if the flag says otherwise."""
        window = live_window(now=NOW, last_sync_at=None, first_sync=False, oldest_open_hold=None)
        assert window.start == NOW - timedelta(days=SIMPLEFIN_MAX_WINDOW_DAYS)

    def test_incremental_window_overlaps_the_previous_run(self):
        """The bridge asks for ~5 days of overlap so a late-posted row dated
        before the last run is not missed."""
        last = NOW - timedelta(days=2)
        window = live_window(now=NOW, last_sync_at=last, first_sync=False, oldest_open_hold=None)
        assert window.start == last - timedelta(days=SYNC_OVERLAP_DAYS)

    def test_live_window_sends_no_end_date(self):
        """The protocol's upper bound is exclusive, so naming today would drop
        today's transactions."""
        assert (
            live_window(now=NOW, last_sync_at=NOW, first_sync=False, oldest_open_hold=None).end
            is None
        )


class TestWindowCoversOpenHolds:
    """Class (a) of rows the bank no longer reports: a hold older than an
    hourly run's few days was outside every later window, so its absence was
    never judged and it stayed pending in the register for good."""

    def test_a_hold_older_than_the_overlap_pulls_the_window_back_to_its_day(self):
        hold = date(2026, 9, 6)
        window = live_window(
            now=NOW, last_sync_at=NOW - timedelta(hours=1), first_sync=False, oldest_open_hold=hold
        )
        assert window.start == datetime(2026, 9, 6, tzinfo=UTC)
        assert judged_from(window.start) == hold

    def test_a_recent_hold_leaves_the_window_alone(self):
        last = NOW - timedelta(hours=1)
        window = live_window(
            now=NOW, last_sync_at=last, first_sync=False, oldest_open_hold=NOW.date()
        )
        assert window.start == last - timedelta(days=SYNC_OVERLAP_DAYS)

    def test_a_hold_older_than_the_cap_is_floored(self):
        """The bridge answers 90 days at most; such a hold cannot be asked
        about, and stays as it is."""
        window = live_window(
            now=NOW,
            last_sync_at=NOW - timedelta(hours=1),
            first_sync=False,
            oldest_open_hold=date(2026, 1, 1),
        )
        assert window.start == NOW - timedelta(days=SIMPLEFIN_MAX_WINDOW_DAYS)


class TestJudgedFrom:
    def test_a_window_starting_mid_day_judges_from_the_next_day(self):
        """The bridge filters by the moment, so the start day's earlier rows
        were not in the answer — not dropped by the bank."""
        assert judged_from(datetime(2026, 9, 11, 14, 0, tzinfo=UTC)) == date(2026, 9, 12)

    def test_a_window_starting_at_midnight_judges_its_first_day(self):
        assert judged_from(datetime(2026, 9, 11, tzinfo=UTC)) == date(2026, 9, 11)


class TestBackfillWindows:
    def test_tiles_are_contiguous_and_within_the_cap(self):
        windows = backfill_windows(now=NOW, earliest_wanted=NOW - timedelta(days=400))
        assert windows
        for w in windows:
            assert (w.end - w.start).days <= SIMPLEFIN_MAX_WINDOW_DAYS + 1
        # Newest first, each starting where the previous one began.
        for earlier, later in zip(windows, windows[1:]):
            assert later.end == earlier.start + timedelta(days=1)

    def test_tiles_cover_the_whole_span(self):
        earliest = NOW - timedelta(days=400)
        windows = backfill_windows(now=NOW, earliest_wanted=earliest)
        assert min(w.start for w in windows) == earliest
        assert max(w.end for w in windows) == NOW + timedelta(days=1)

    def test_every_tile_names_an_exclusive_end_date(self):
        """Without the extra day the boundary day falls between two tiles."""
        windows = backfill_windows(now=NOW, earliest_wanted=NOW - timedelta(days=100))
        assert all(w.end is not None for w in windows)
        assert windows[0].end == NOW + timedelta(days=1)

    def test_nothing_to_backfill_is_no_requests(self):
        assert backfill_windows(now=NOW, earliest_wanted=NOW) == []
        assert backfill_windows(now=NOW, earliest_wanted=NOW + timedelta(days=5)) == []

    def test_a_short_span_is_one_request(self):
        assert len(backfill_windows(now=NOW, earliest_wanted=NOW - timedelta(days=10))) == 1


class TestWindowAnchor:
    """The next window is measured from the bank's clock, not ours.

    The lapse report: a bridge's link lapsed, every hourly run still stamped the
    account with its own time, and the first run after re-authenticating
    asked for a window that began a day after two rows had posted. The
    bridge's `balance-date` had frozen before those rows — the one signal
    that said nothing new had been served.
    """

    def test_a_frozen_balance_date_holds_the_window_back(self):
        frozen = NOW - timedelta(days=8)
        assert window_anchor(NOW, frozen) == frozen
        window = live_window(
            now=NOW,
            last_sync_at=window_anchor(NOW, frozen),
            first_sync=False,
            oldest_open_hold=None,
        )
        assert window.start == frozen - timedelta(days=SYNC_OVERLAP_DAYS)

    def test_a_balance_date_ahead_of_the_stamp_is_capped_at_the_stamp(self):
        """A bridge clock running ahead cannot push the window past the moment
        we actually asked."""
        assert window_anchor(NOW, NOW + timedelta(hours=3)) == NOW

    def test_no_balance_date_leaves_the_stamp_as_it_was(self):
        assert window_anchor(NOW, None) == NOW

    def test_no_stamp_is_still_the_full_window(self):
        """A relink clears the stamp so the account is owed the floor; a
        balance date must not quietly narrow that."""
        assert window_anchor(None, NOW - timedelta(days=2)) is None

    def test_six_stale_runs_do_not_walk_the_window_past_the_stretch(self):
        """Six hourly runs answered from a refresh frozen eight days ago, the
        last stamped an hour ago. A row posted six days ago — inside the stale
        stretch — is still inside the next window. On the stamp alone it fell
        a day outside it."""
        frozen = NOW - timedelta(days=8)
        last_run = NOW - timedelta(hours=1)
        row_posted = NOW - timedelta(days=6)

        def start(anchor: datetime | None) -> datetime:
            return live_window(
                now=NOW, last_sync_at=anchor, first_sync=False, oldest_open_hold=None
            ).start

        assert start(last_run) > row_posted, "the old rule: the stamp alone walked past the row"
        assert start(window_anchor(last_run, frozen)) <= row_posted


class TestHeldByLapse:
    """An account a `con.auth` names keeps its stamp, like an orphan."""

    def test_no_lapse_holds_nothing(self):
        assert held_by_lapse("CON-harborstone", set()) is False

    def test_the_named_connection_is_held(self):
        assert held_by_lapse("CON-harborstone", {"CON-harborstone"}) is True

    def test_another_connection_is_stamped(self):
        assert held_by_lapse("CON-sapphire", {"CON-harborstone"}) is False

    def test_a_lapse_that_names_no_connection_holds_every_account(self):
        """Holding costs a wider window, which dedupe absorbs; advancing a
        wrong stamp loses rows for good."""
        assert held_by_lapse("CON-sapphire", {None}) is True

    def test_an_account_with_no_connection_is_held_during_a_lapse(self):
        assert held_by_lapse(None, {"CON-harborstone"}) is True


class TestAccountsBehindLapse:
    """The one rule for which accounts a `con.auth` is about: the run record,
    the stamp it holds, and the health check all ask it."""

    REFS = {"checking": "CON-harborstone", "visa": "CON-sapphire", "hysa": None}

    def test_names_the_account_on_the_lapsed_connection(self):
        assert "checking" in accounts_behind_lapse("CON-harborstone", self.REFS)

    def test_leaves_an_account_on_another_connection(self):
        assert "visa" not in accounts_behind_lapse("CON-harborstone", self.REFS)

    def test_names_an_account_whose_connection_is_not_known(self):
        """Per `held_by_lapse`: when the account does not say, it is held."""
        assert accounts_behind_lapse("CON-harborstone", self.REFS) == ["checking", "hysa"]

    def test_an_error_naming_no_connection_names_every_account(self):
        assert accounts_behind_lapse(None, self.REFS) == ["checking", "visa", "hysa"]
