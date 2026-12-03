"""Date helpers: which clock answers "what day is it".

`date.today()` is server-local; a self-hosted box in any timezone would
stamp transaction dates and rate-limit day boundaries inconsistently with
the app's UTC-based reset messaging. Use these instead — `today_utc` for the
app's own bookkeeping, `today_server_local` for the household's day when no
browser is there to say it, `recorded_on` when one is.
"""

from datetime import UTC, date, datetime


def today_utc() -> date:
    return datetime.now(UTC).date()


def today_server_local() -> date:
    """The household's today, for a decision the server makes with no browser
    involved — the nightly run that posts scheduled transactions, and the
    migration that rolled overdue schedules forward.

    The one clock for those. `TZ` in the environment is the household's day
    (.env.example): the scheduler's cron already fires in that zone, so a
    job that then asked for the UTC date would, west of UTC, post tomorrow's
    rent at five past midnight local — or, east of it, yesterday's. A path a
    person drives sends `client_today` instead (see `recorded_on`).
    """
    return datetime.now().astimezone().date()


def client_day(client_today: date | None) -> date:
    """The person's today from their browser, trusted within a day of the
    server's UTC date — every timezone on Earth is — and otherwise the UTC
    date. A rule that refuses "a day still to come" needs this: an API caller
    could otherwise name any day as its today."""
    utc = today_utc()
    if client_today is not None and abs((client_today - utc).days) <= 1:
        return client_today
    return utc


def recorded_on(explicit: date | None, client_today: date | None) -> date:
    """The date to stamp on a figure a person has just recorded.

    Three clocks, in falling order of authority:

    1. ``explicit`` — they picked a date, so today is not the question.
    2. ``client_today`` — the browser's local date. **This** is the person's
       today, and the server cannot derive it: it does not know their
       timezone, and asking its own clock answers a different question.
    3. ``today_utc()`` — last resort, for a caller that sent neither.

    Reaching (3) is a small lie every evening west of UTC, where it is
    already tomorrow: a house valued on Tuesday night was dated Wednesday,
    and the asset register said so. It stays as the fallback because an API
    caller outside the browser has no better answer, but every UI path sends
    ``client_today`` so the ledger records the day the person was living in.

    One home for this because four endpoints stamp such a date — two on
    assets, two on liabilities — and `assets.py` already describes its value
    endpoints as "near-copies of the liability balance-snapshot ones".
    """
    return explicit or client_today or today_utc()
