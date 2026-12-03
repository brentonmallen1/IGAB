"""The wishlist's rules, pure.

Reach, project rollups, cooling-off, review due, still-wanted, the drain
impact — everything the Wishlist tab states about a wish that is not simply
a stored field. No I/O: the service gathers balances and paces, this decides
what they mean, and every rule is a one-line test.

The one figure this never computes is an envelope's balance: that is the
budget page's number, handed in from `BudgetService.get_category_balance`.
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from igab.domain.dates import add_months, months_ending
from igab.domain.money import quantize_cents

ZERO = Decimal("0")
ONE = Decimal("1")

DEFAULT_COOLING_DAYS = 30
#: The longest cooling-off a wish may be given, in days — at creation, on an
#: edit, or as the default for new wishes. Served, so the form's validation
#: never spells its own 365.
MAX_COOLING_DAYS = 365


def cooling_days_arg(value: Any) -> int | None:
    """A cooling-off length someone named, or None for "the usual".

    Whole days, within `MAX_COOLING_DAYS`; anything else is refused rather
    than clamped, so a wish never cools for a period nobody chose.
    """
    if value is None or value == "":
        return None
    try:
        number = float(value)
        whole = not isinstance(value, bool) and number == int(number)
    except (TypeError, ValueError, OverflowError) as exc:
        # OverflowError: an integer too large to be a float, or an infinity.
        raise ValueError("The cooling-off must be a whole number of days.") from exc
    if not whole:
        raise ValueError("The cooling-off must be a whole number of days.")
    if not 0 <= number <= MAX_COOLING_DAYS:
        raise ValueError(f"The cooling-off must be between 0 and {MAX_COOLING_DAYS} days.")
    return int(number)


#: How long a wish's name may be: the column's width, the form's limit and
#: the assistant's, from one number.
WISH_NAME_MAX = 200

#: How long a "why I'm waiting" may be. Served like `MAX_COOLING_DAYS`, so
#: the form never spells its own. A sentence or three: it is read back
#: at the moment of temptation, and a page of it would not be.
WAIT_REASON_MAX = 500
#: How long a wish's link and its notes may be: the form's limit and the
#: assistant's, from one number each.
WISH_URL_MAX = 2000
WISH_NOTES_MAX = 2000
DEFAULT_REVIEW_DAYS = 90
#: The review cadence's bounds. Served like `MAX_COOLING_DAYS`, so the
#: settings form validates against the range the server actually enforces
#: rather than spelling its own 7 and 365 beside it.
MIN_REVIEW_DAYS = 7
MAX_REVIEW_DAYS = 365
#: "Added a while ago and still wanted" — the line the feature exists for.
STILL_WANTED_MONTHS = 3
#: How many wishes may be pinned as top priorities at once. A hard cap, and
#: deliberately small: a spotlight that holds everything holds nothing. The
#: server enforces it and serves it, so the client never spells its own 3.
PRIORITY_LIMIT = 3

ReachState = Literal["now", "months", "no_rate", "unlinked"]
ProjectState = Literal["now", "months", "no_rate", "unlinked", "mixed", "complete", "empty"]


@dataclass(frozen=True)
class WishInput:
    id: UUID
    project_id: UUID | None
    category_id: UUID | None
    cost: Decimal
    priority: int
    created_at: date
    status: str


@dataclass(frozen=True)
class ProjectInput:
    id: UUID
    category_id: UUID | None


@dataclass(frozen=True)
class Funding:
    """An envelope as the budget page reads it, plus how fast it fills."""

    available: Decimal
    monthly_rate: Decimal | None


@dataclass(frozen=True)
class Reach:
    state: ReachState
    months: int | None
    date: date | None
    #: What the wishes ahead of this one in the same envelope still need.
    ahead_cost: Decimal
    #: 0–1, net of the wishes ahead.
    progress: Decimal


@dataclass(frozen=True)
class ProjectSummary:
    item_count: int
    open_count: int
    #: What the open wishes still cost, together.
    total_cost: Decimal
    affordable_now: int
    funded_by: date | None
    state: ProjectState
    complete: bool


def effective_category(wish: WishInput, projects: Mapping[UUID, ProjectInput]) -> UUID | None:
    """A wish's own envelope, else its project's."""
    if wish.category_id is not None:
        return wish.category_id
    if wish.project_id is not None and wish.project_id in projects:
        return projects[wish.project_id].category_id
    return None


def added_on(recorded: date | None, created_at: datetime) -> date:
    """The day a wish was added — what "14 days" of cooling-off counts from,
    and what review and still-wanted measure age by.

    `recorded` is the person's own date, stamped at creation from the
    browser's `client_today` (see `utils/clock.recorded_on`). The instant
    `created_at` cannot answer it: every evening west of UTC its date is
    already tomorrow, so "14 days after added" would have landed a day late.
    A row with no recorded date — added before the column existed, or
    restored from a snapshot that predates it — falls back to the instant's
    own date, which is what every reader used until then.
    """
    return recorded if recorded is not None else created_at.date()


def affirmed_on(recorded: date | None, affirmed_at: datetime | None) -> date | None:
    """The day a wish was last affirmed, in the person's own date.

    The twin of `added_on`, and for the same reason: `review_due` measures
    the gap between this and today, while every other date it handles is a
    local one. Comparing a UTC day with local days made the cadence a day
    out every evening west of UTC. None when the wish has never been
    affirmed — the review clock then runs from the day it was added.
    """
    if recorded is not None:
        return recorded
    return affirmed_at.date() if affirmed_at is not None else None


def cooling_until_for(added: date, days: int) -> date:
    """The end of a cooling-off `days` long, counted from the day the wish was
    added. One rule for both ways of setting it: at creation, where added is
    today, and on an edit, where it may be long past — which can put the end
    in the past too, and that is simply a wish no longer cooling off."""
    return added + timedelta(days=max(0, days))


def trailing_average(
    assigned_by_month: Mapping[date, Decimal], month: date, months: int = 3
) -> Decimal:
    """Average assigned over this month and the ones before it, missing
    months counted as nothing — the fallback pace when no target says one."""
    total = sum((assigned_by_month.get(m, ZERO) for m in months_ending(month, months)), ZERO)
    return quantize_cents(total / months)


def _months_to_cover(remaining: Decimal, rate: Decimal) -> int:
    quotient = remaining / rate
    months = int(quotient)
    return months + 1 if quotient > months else months


def reach_for(
    wishes: Iterable[WishInput],
    projects: Mapping[UUID, ProjectInput],
    funding: Mapping[UUID, Funding],
    today: date,
) -> dict[UUID, Reach]:
    """When each open wish can be afforded, from its envelope's real balance.

    One queue per envelope: every open wish drawing on it, whatever project
    it sits in, in priority order — two projects funded from one envelope
    genuinely compete for it, and the wishlist says so rather than promising
    both. A wish ahead in the queue is counted before the one behind it.
    """
    out: dict[UUID, Reach] = {}
    by_envelope: dict[UUID, list[WishInput]] = {}
    for wish in wishes:
        if wish.status != "open":
            continue
        envelope = effective_category(wish, projects)
        if envelope is None or envelope not in funding:
            out[wish.id] = Reach("unlinked", None, None, ZERO, ZERO)
            continue
        by_envelope.setdefault(envelope, []).append(wish)

    for envelope, queue in by_envelope.items():
        fund = funding[envelope]
        cumulative = ZERO
        for wish in sorted(queue, key=lambda w: (w.priority, w.created_at, str(w.id))):
            ahead = cumulative
            cost = quantize_cents(wish.cost)
            cumulative += cost
            covered = fund.available - ahead
            if cost <= ZERO:
                progress = ONE
            else:
                progress = min(ONE, max(ZERO, covered / cost)).quantize(Decimal("0.01"))
            # A wish that costs nothing is reachable now, whatever the
            # envelope holds. Leaning on `available >= cumulative` alone said
            # "fully funded" and "eight months away" about the same free
            # wish, because an overspent envelope fails that test at any cost.
            if cost <= ZERO or fund.available >= cumulative:
                out[wish.id] = Reach("now", 0, today, ahead, ONE)
                continue
            rate = fund.monthly_rate
            if rate is None or rate <= ZERO:
                out[wish.id] = Reach("no_rate", None, None, ahead, progress)
                continue
            months = _months_to_cover(cumulative - fund.available, rate)
            out[wish.id] = Reach("months", months, add_months(today, months), ahead, progress)
    return out


def project_summary(
    project_id: UUID, wishes: Iterable[WishInput], reach: Mapping[UUID, Reach]
) -> ProjectSummary:
    members = [w for w in wishes if w.project_id == project_id]
    open_ = [w for w in members if w.status == "open"]
    total = sum((quantize_cents(w.cost) for w in open_), ZERO)
    reaches = [reach[w.id] for w in open_ if w.id in reach]
    now = sum(1 for r in reaches if r.state == "now")

    if not members:
        state: ProjectState = "empty"
    elif not open_:
        state = "complete"
    elif all(r.state == "now" for r in reaches):
        state = "now"
    elif all(r.state in ("now", "months") for r in reaches):
        state = "months"
    elif all(r.state == "unlinked" for r in reaches):
        state = "unlinked"
    elif all(r.state == "no_rate" for r in reaches):
        state = "no_rate"
    else:
        state = "mixed"

    funded_by = None
    if state in ("now", "months") and reaches:
        funded_by = max(r.date for r in reaches if r.date is not None)

    return ProjectSummary(
        item_count=len(members),
        open_count=len(open_),
        total_cost=total,
        affordable_now=now,
        funded_by=funded_by,
        state=state,
        complete=bool(members) and not open_,
    )


def is_cooling(cooling_until: date | None, today: date) -> bool:
    """Is a wish still inside its cooling-off period on `today`?

    The period is over ON its end date — a purchase or a drop that day counts
    as having waited (`_ended_after_cooling`). A wish with no period is not
    cooling. The Wishlist tab's "cooling" badge, the review clock and the
    report's "ready to decide" all ask this; each spelled it inline.
    """
    return cooling_until is not None and cooling_until > today


def review_due(
    created: date,
    last_affirmed: date | None,
    cooling_until: date | None,
    review_days: int,
    today: date,
) -> bool:
    """Not affirmed for `review_days`. A wish still cooling off is not asked —
    it has not had its chance yet."""
    if is_cooling(cooling_until, today):
        return False
    since = last_affirmed if last_affirmed is not None else created
    return since + timedelta(days=review_days) <= today


def still_wanted(wishes: Iterable[WishInput], today: date) -> tuple[int, int]:
    """(open wishes older than three months, all wishes that old)."""
    cutoff = add_months(today, -STILL_WANTED_MONTHS)
    old = [w for w in wishes if w.created_at <= cutoff]
    return sum(1 for w in old if w.status == "open"), len(old)


def could_be_unsettled(*, status: str, owns_envelope: bool, envelope_live: bool) -> bool:
    """The half of `unsettled` that needs no money.

    Split out so the caller can skip the balance query for a wish that cannot
    be unfinished whatever its envelope holds — one query per piece of
    unfinished business rather than one per wish — without restating the
    predicate at the call site. `unsettled` is still the rule; this is its
    first clause, named.
    """
    return status != "open" and owns_envelope and envelope_live


def unsettled(
    *,
    status: str,
    owns_envelope: bool,
    envelope_live: bool,
    available: Decimal,
    has_goal: bool,
) -> bool:
    """Is this wish's own envelope still standing after the wish ended?

    The question the wishlist got wrong: dropping a wish flipped a status and
    left the envelope, its savings goal and its money behind, with nothing on
    any screen saying so. An ended wish whose envelope still holds money — or
    still carries the goal that was the wish's cost — is unfinished business,
    and stays unfinished until someone says where the money goes.

    Derived, never stored: settling clears what this reads, so the prompt
    disappears by itself and no `settled_at` flag can disagree with the
    budget. An archived envelope is settled by definition — `archive` refuses
    while a balance remains, so there is nothing left to decide.

    `available` is the budget page's figure, handed in. A negative one counts:
    an overspent envelope left behind is a hole someone has to cover, which is
    exactly as unfinished as money left sitting.
    """
    if not could_be_unsettled(
        status=status, owns_envelope=owns_envelope, envelope_live=envelope_live
    ):
        return False
    return available != ZERO or has_goal


def drain_impact(amount: Decimal, pace: Decimal | None) -> Decimal | None:
    """How much further away a wish is, in months, after `amount` left its
    envelope at `pace` a month. None when there is no pace to measure by."""
    if pace is None or pace <= ZERO or amount <= ZERO:
        return None
    return (amount / pace).quantize(Decimal("0.01"))


@dataclass(frozen=True)
class DisciplineInput:
    """One wish, as the discipline stats read it."""

    status: str
    cost: Decimal
    created_at: date
    cooling_until: date | None
    done_at: date | None
    dropped_at: date | None


@dataclass(frozen=True)
class Discipline:
    """What the cooling-off period actually did.

    The headline is `resisted_total`: money that was wanted, waited on, and
    then not spent. Every other figure here is context for it.
    """

    cooled_then_bought: int
    cooled_then_dropped: int
    bought_early: int
    #: Dropped BEFORE the cooling-off period ended.
    #:
    #: This used to be counted as `cooled_then_dropped`, so a wish abandoned on
    #: day three of thirty was reported under "waited, then decided against".
    #: It is still resisted money and still good discipline — it just is not
    #: what the cooling-off period did, and the report exists to say what the
    #: period did. The `done` branch had drawn this distinction all along.
    dropped_early: int
    still_open: int
    #: Open wishes whose cooling-off is over (or that never had one): the
    #: wait has done its part, and what is left is a decision. The rest of
    #: `still_open` is `still_cooling`; the two partition it.
    ready_to_decide: int
    still_cooling: int
    #: Every decided wish — bought or dropped — whose ending can be placed
    #: against its cooling-off period, and how many of those came after it.
    #: This is what the waiting period did, and the report leads with it:
    #: "Resisted" counts a wish dropped on day three of thirty, which the
    #: wait played no part in.
    decided_count: int
    waited_out_count: int
    #: `waited_out_count / decided_count`; None with nothing decided, which
    #: is not 0%.
    waited_out_share: float | None
    #: Every dropped wish — waited on, abandoned early, or unplaceable. The
    #: money was wanted and not spent whichever it was.
    resisted_total: Decimal
    #: How many wishes `resisted_total` sums. The card quoted
    #: `cooled_then_dropped` beside it, so once early drops moved to their own
    #: bucket the figure covered wishes its count did not: "$300 — 0 talked
    #: yourself out of".
    resisted_count: int
    bought_total: Decimal
    #: How many wishes `bought_total` sums — the card's count, as
    #: `resisted_count` is Resisted's.
    bought_count: int
    open_total: Decimal
    #: Mean days from adding a wish to buying it. None with nothing bought —
    #: an average of no days is not zero days.
    avg_days_to_buy: int | None
    avg_wish_cost: Decimal | None
    #: Wishes whose ending we cannot place against their cooling-off period,
    #: because they predate `dropped_at` or never had a cooling period. Shown
    #: rather than folded into a bucket they might not belong in.
    unplaced: int


def _ended_after_cooling(ended: date | None, cooling_until: date | None) -> bool | None:
    """Whether an ending came after the cooling-off period. None when the
    question does not apply — no ending, or no cooling period to be after."""
    if ended is None or cooling_until is None:
        return None
    return ended >= cooling_until


def discipline(wishes: Iterable[DisciplineInput], today: date) -> Discipline:
    """Cooling-off outcomes across every wish, open and closed, on `today`
    — the reader's day, which decides whether an open wish is still cooling.

    `bought_early` counts a wish bought before its cooling-off period ended,
    and `dropped_early` one abandoned before it ended — both are the period
    not having run, and neither is what it did.
    That is possible because the date is editable after the fact, and it is
    worth seeing rather than hiding: the point of the number is honesty about
    the habit, not a score.
    """
    cooled_bought = cooled_dropped = early = dropped_early = still_open = unplaced = 0
    resisted_count = bought_count = ready = 0
    resisted = bought = open_total = ZERO
    days: list[int] = []
    costs: list[Decimal] = []

    for w in wishes:
        costs.append(w.cost)
        if w.status == "open":
            still_open += 1
            open_total += w.cost
            if not is_cooling(w.cooling_until, today):
                ready += 1
            continue

        ended = w.done_at if w.status == "done" else w.dropped_at
        after = _ended_after_cooling(ended, w.cooling_until)
        if w.status == "done":
            bought += w.cost
            bought_count += 1
            if ended is not None:
                days.append((ended - w.created_at).days)
            if after is True:
                cooled_bought += 1
            elif after is False:
                early += 1
            else:
                unplaced += 1
        else:  # dropped
            resisted += w.cost
            resisted_count += 1
            if after is True:
                cooled_dropped += 1
            elif after is False:
                dropped_early += 1
            else:
                unplaced += 1

    waited_out = cooled_bought + cooled_dropped
    decided = waited_out + early + dropped_early
    return Discipline(
        cooled_then_bought=cooled_bought,
        cooled_then_dropped=cooled_dropped,
        bought_early=early,
        dropped_early=dropped_early,
        still_open=still_open,
        ready_to_decide=ready,
        still_cooling=still_open - ready,
        decided_count=decided,
        waited_out_count=waited_out,
        waited_out_share=waited_out / decided if decided else None,
        resisted_total=quantize_cents(resisted),
        resisted_count=resisted_count,
        bought_total=quantize_cents(bought),
        bought_count=bought_count,
        open_total=quantize_cents(open_total),
        avg_days_to_buy=round(sum(days) / len(days)) if days else None,
        avg_wish_cost=quantize_cents(sum(costs, ZERO) / len(costs)) if costs else None,
        unplaced=unplaced,
    )
