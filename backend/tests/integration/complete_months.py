"""Dates in the last complete calendar months, for figures averaged over them.

The essentials figure is "average spending over the last 3 complete months".
Four tests placed a row 5, 35 and 65 days back and expected one per month —
true on most days, and false on the 5th of December, when 35 and 65 days back
are both October and the average read $1,800 instead of $1,200. Thirty days
is not a month. A test that means "one in each month" asks for that here.
"""

from datetime import date, timedelta


def one_day_in_each(months: int, *, today: date | None = None, day: int = 10) -> list[date]:
    """The `day`-th of each of the last `months` complete months, newest first."""
    first = (today or date.today()).replace(day=1)
    days: list[date] = []
    for _ in range(months):
        first = (first - timedelta(days=1)).replace(day=1)
        days.append(first.replace(day=day))
    return days
