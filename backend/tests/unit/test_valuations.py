"""The blended figure of a house's estimators (`domain.valuations`).

Figures are invented and round enough to check on paper.
"""

from datetime import date
from decimal import Decimal

import pytest

from igab.domain.valuations import (
    BLEND_METHODS,
    DEFAULT_BLEND,
    STALE_AFTER_DAYS,
    ValuePoint,
    blend_method,
    blend_on,
    blended_series,
    history_points,
    latest_on,
)

DAY = date(2026, 12, 9)


def pts(*pairs: tuple[str, str]) -> list[ValuePoint]:
    return [ValuePoint(date.fromisoformat(d), Decimal(v)) for d, v in pairs]


class TestLatestOn:
    def test_the_newest_point_on_or_before_the_day(self):
        series = pts(("2026-11-01", "500000"), ("2026-12-01", "510000"), ("2026-12-20", "999"))
        assert latest_on(series, DAY, 45) == Decimal("510000")

    def test_order_does_not_matter(self):
        series = pts(("2026-12-01", "510000"), ("2026-11-01", "500000"))
        assert latest_on(series, DAY, 45) == Decimal("510000")

    def test_nothing_before_the_day_is_none(self):
        assert latest_on(pts(("2026-12-10", "1")), DAY, 45) is None

    def test_a_point_exactly_at_the_window_edge_still_counts(self):
        edge = date.fromordinal(DAY.toordinal() - 45)
        assert latest_on([ValuePoint(edge, Decimal("1"))], DAY, 45) == Decimal("1")
        older = date.fromordinal(DAY.toordinal() - 46)
        assert latest_on([ValuePoint(older, Decimal("1"))], DAY, 45) is None


BOTH = pytest.mark.parametrize("method", BLEND_METHODS)


class TestBlendOn:
    @BOTH
    def test_no_estimators_is_none_not_zero(self, method):
        """An asset with no live estimate records nothing — never $0."""
        assert blend_on({}, DAY, method=method) is None
        assert blend_on({"zillow": []}, DAY, method=method) is None

    @BOTH
    def test_one_estimator_is_its_own_figure(self, method):
        series = {"zillow": pts(("2026-12-01", "512300"))}
        assert blend_on(series, DAY, method=method) == Decimal("512300.00")

    def test_each_estimator_counts_once(self):
        """Realtor.com's three models are three opinions, Zillow one: five
        figures, equal weight."""
        series = {
            "zillow": pts(("2026-12-01", "500000")),
            "redfin": pts(("2026-12-05", "510000")),
            "quantarium": pts(("2026-12-02", "490000")),
            "cotality": pts(("2026-11-09", "400000")),
            "collateral": pts(("2026-12-04", "600000")),
        }
        assert blend_on(series, DAY, method="mean") == Decimal("500000.00")
        assert blend_on(series, DAY, method="median") == Decimal("500000.00")

    def test_one_low_model_drags_the_mean_and_not_the_median(self):
        """The reason the median is the default: four models near 500k and
        one a fifth under. The mean falls 20k below the pack; the median
        stays inside it."""
        series = {
            "zillow": pts(("2026-12-01", "500000")),
            "redfin": pts(("2026-12-01", "505000")),
            "quantarium": pts(("2026-12-01", "495000")),
            "cotality": pts(("2026-12-01", "400000")),
            "collateral": pts(("2026-12-01", "510000")),
        }
        assert blend_on(series, DAY, method="mean") == Decimal("482000.00")
        assert blend_on(series, DAY, method="median") == Decimal("500000.00")

    def test_an_even_count_median_is_the_mean_of_the_middle_two(self):
        series = {
            "a": pts(("2026-12-01", "400000")),
            "b": pts(("2026-12-01", "500000")),
            "c": pts(("2026-12-01", "510000")),
            "d": pts(("2026-12-01", "900000")),
        }
        assert blend_on(series, DAY, method="median") == Decimal("505000.00")

    def test_the_median_rounds_its_middle_pair_half_even(self):
        series = {
            "a": pts(("2026-12-01", "100000.00")),
            "b": pts(("2026-12-01", "100000.01")),
        }
        # 100000.005 → half-even → .00
        assert blend_on(series, DAY, method="median") == Decimal("100000.00")

    @BOTH
    def test_a_stale_series_drops_out_rather_than_dragging_the_figure(self, method):
        series = {
            "zillow": pts(("2026-12-01", "500000")),
            # Last read in the spring: no longer an opinion about today.
            "redfin": pts(("2026-04-01", "300000")),
        }
        assert blend_on(series, DAY, method=method) == Decimal("500000.00")

    def test_the_mean_rounds_to_the_cent_half_even(self):
        series = {
            "a": pts(("2026-12-01", "100000.00")),
            "b": pts(("2026-12-01", "100000.01")),
        }
        # 100000.005 → half-even → .00
        assert blend_on(series, DAY, method="mean") == Decimal("100000.00")
        series["c"] = pts(("2026-12-01", "100000.01"))
        # 300000.02 / 3 = 100000.00666… → .01
        assert blend_on(series, DAY, method="mean") == Decimal("100000.01")

    @BOTH
    def test_a_non_positive_figure_raises_rather_than_blending_down(self, method):
        with pytest.raises(ValueError):
            blend_on({"zillow": [ValuePoint(DAY, Decimal("0"))]}, DAY, method=method)
        with pytest.raises(ValueError):
            blend_on({"zillow": [ValuePoint(DAY, Decimal("-5"))]}, DAY, method=method)

    def test_the_defaults_are_the_documented_ones(self):
        assert STALE_AFTER_DAYS == 45
        assert DEFAULT_BLEND == "median"
        assert BLEND_METHODS == ("median", "mean")


class TestBlendedSeries:
    def test_one_point_per_day_any_estimator_moved(self):
        series = {
            "zillow": pts(("2026-11-01", "500000"), ("2026-12-01", "520000")),
            "redfin": pts(("2026-11-15", "540000")),
        }
        assert blended_series(series, method="mean") == [
            ValuePoint(date(2026, 11, 1), Decimal("500000.00")),
            ValuePoint(date(2026, 11, 15), Decimal("520000.00")),
            ValuePoint(date(2026, 12, 1), Decimal("530000.00")),
        ]

    def test_the_method_reaches_every_day(self):
        series = {
            "a": pts(("2026-12-01", "400000")),
            "b": pts(("2026-12-01", "500000")),
            "c": pts(("2026-12-01", "510000")),
        }
        assert blended_series(series, method="median") == [
            ValuePoint(date(2026, 12, 1), Decimal("500000.00"))
        ]
        assert blended_series(series, method="mean") == [
            ValuePoint(date(2026, 12, 1), Decimal("470000.00"))
        ]

    @BOTH
    def test_days_with_no_live_estimator_are_skipped(self, method):
        series = {"zillow": pts(("2026-01-01", "500000"), ("2026-12-01", "520000"))}
        days = [date(2026, 1, 1), date(2026, 6, 1), date(2026, 12, 1)]
        assert [p.date for p in blended_series(series, days, method=method)] == [
            date(2026, 1, 1),
            date(2026, 12, 1),
        ]


class TestBlendMethod:
    @pytest.mark.parametrize("stored", ["median", "mean"])
    def test_a_known_method_is_read_as_itself(self, stored):
        assert blend_method(stored) == stored

    @pytest.mark.parametrize("stored", [None, "", "average", "MEDIAN"])
    def test_anything_else_is_the_default(self, stored):
        assert blend_method(stored) == DEFAULT_BLEND


class TestHistoryPoints:
    """What net worth counts before a house's register begins: from the day
    it was bought up to its first register point."""

    SERIES = {
        "zillow": pts(("2026-09-01", "500000"), ("2026-10-01", "510000"), ("2026-11-01", "520000")),
        "redfin": pts(("2026-10-15", "530000")),
    }

    def window(self, since, until, method="mean"):
        return history_points(
            self.SERIES,
            method=method,
            since=date.fromisoformat(since) if since else None,
            until=date.fromisoformat(until) if until else None,
        )

    def test_a_point_on_the_purchase_day_then_every_estimator_date(self):
        assert self.window("2026-09-20", "2026-11-05") == [
            ValuePoint(date(2026, 9, 20), Decimal("500000.00")),
            ValuePoint(date(2026, 10, 1), Decimal("510000.00")),
            ValuePoint(date(2026, 10, 15), Decimal("520000.00")),  # (510k + 530k) / 2
            ValuePoint(date(2026, 11, 1), Decimal("525000.00")),  # (520k + 530k) / 2
        ]

    def test_nothing_from_before_the_purchase(self):
        assert self.window("2026-10-10", "2026-12-01")[0] == ValuePoint(
            date(2026, 10, 10), Decimal("510000.00")
        )

    def test_the_register_day_and_after_are_left_to_the_register(self):
        days = [p.date for p in self.window("2026-09-01", "2026-10-15")]
        assert days == [date(2026, 9, 1), date(2026, 10, 1)]

    def test_a_purchase_day_with_no_live_estimate_waits_for_one(self):
        """Bought long before the estimates begin: the house counts from the
        first estimate, not as zero-then-a-jump made up for the gap."""
        assert self.window("2025-02-25", "2026-10-02")[0].date == date(2026, 9, 1)

    @pytest.mark.parametrize(
        ("since", "until"),
        [
            (None, "2026-11-01"),  # no purchase date
            ("2026-10-01", None),  # no register yet
            ("2026-10-01", "2026-10-01"),  # valued the day it was bought
            ("2026-11-01", "2026-10-01"),  # valued before it was bought
        ],
    )
    def test_no_window_counts_nothing(self, since, until):
        assert self.window(since, until) == []
