/** Date-window math for reports, on YYYY-MM-DD strings.
 *
 * Never parses date strings with `new Date(str)` — that treats date-only
 * strings as UTC midnight, which shifts a calendar day for anyone west of
 * Greenwich. All arithmetic goes through local-calendar components instead.
 */

// The Date → YYYY-MM-DD conversion lives in utils/dates (`toISODate`): this
// module had the one copy the reports read, beside a second name for it and
// three more spellings elsewhere in utils/.
import { addMonths, currentMonthStart, toISODate, today } from './dates'

function parts(s: string): [number, number, number] {
  const [y, m, d] = s.split('-').map(Number)
  return [y, m, d]
}

/** Add (or subtract) whole days; the Date constructor normalizes the calendar. */
export function addDaysISO(s: string, days: number): string {
  const [y, m, d] = parts(s)
  return toISODate(new Date(y, m - 1, d + days))
}

/** Difference in calendar days (b - a). Counted in UTC, so a daylight-saving
 *  change between the two cannot make a day 23 hours long and round wrong.
 *  The one copy: schedule reminders and payment due dates read it. */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = parts(a)
  const [by, bm, bd] = parts(b)
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000)
}

/** The equal-length window immediately preceding [start, end] (both inclusive).
 * May 1–Jul 21 (82 days) → Feb 8–Apr 30.
 *
 * The server's `domain.dates.previous_window` is the other side of this rule
 * (the Overview's prior period is served); `shared/previous_window_cases.json`
 * holds both to the same cases. */
export function previousWindow(start: string, end: string): { start: string; end: string } {
  const lengthDays = daysBetween(start, end) + 1
  const prevEnd = addDaysISO(start, -1)
  const prevStart = addDaysISO(prevEnd, -(lengthDays - 1))
  return { start: prevStart, end: prevEnd }
}

/** First day of the month `monthsBack` months before the current one. */
export function monthsAgoStartISO(monthsBack: number): string {
  const now = new Date()
  return toISODate(new Date(now.getFullYear(), now.getMonth() - monthsBack, 1))
}

/** A month, the 1st through its last day — unclamped. The window a budget
 * month's Activity counts: a future-dated row later this month is in it.
 * Takes "YYYY-MM" or any date inside the month. */
export function wholeMonthWindow(month: string): { start: string; end: string } {
  const [y, m] = month.split('-').map(Number)
  return {
    start: toISODate(new Date(y, m - 1, 1)),
    end: toISODate(new Date(y, m, 0)), // day 0 of next month = last of this
  }
}

/** Full window of a month, end clamped to today (report queries never run
 * past today, so panel totals must not either). Takes "YYYY-MM" or any date
 * inside the month — the server's month fields arrive as "YYYY-MM-01". */
export function monthWindow(month: string): { start: string; end: string } {
  const { start, end } = wholeMonthWindow(month)
  const t = today()
  return { start, end: end < t ? end : t }
}

/** The days of `month` inside a range — what a month column of a report over
 * that range counted. Bounded by the range alone: a custom range can run past
 * today, and its figures count the rows dated there. */
export function monthWithin(
  month: string,
  range: { startDate: string; endDate: string }
): { startDate: string; endDate: string } {
  const { start, end } = wholeMonthWindow(month)
  return {
    startDate: start > range.startDate ? start : range.startDate,
    endDate: end < range.endDate ? end : range.endDate,
  }
}

/** The days a list of months covers, oldest first: the first one's 1st through
 * the last one's end, or today while it runs. Empty for no months. */
export function monthsPeriod(months: readonly string[]): { start?: string; end?: string } {
  if (months.length === 0) return {}
  return {
    start: monthWindow(months[0]).start,
    end: monthWindow(months[months.length - 1]).end,
  }
}

/** January 1 through today. */
export function yearToDate(): { start: string; end: string } {
  const end = today()
  return { start: `${end.slice(0, 4)}-01-01`, end }
}

/** "This month so far": the 1st through today — the date picker's "This Month
 * so far" preset. */
export function thisMonthWindow(): { start: string; end: string } {
  return monthWindow(currentMonthStart())
}

/** The last complete month, whole. The report filters' default and the date
 * picker's "Last Month" preset are this one value — the picker highlights a
 * preset by string equality, so two spellings of it that drift leave the
 * default matching no preset.
 *
 * The default because a month in progress is half a month: the Overview
 * opened on "This Month", and against pay that lands twice a month it read
 * "105% over income" with one of the two paychecks in. */
export function lastMonthWindow(): { start: string; end: string } {
  return monthWindow(addMonths(currentMonthStart(), -1))
}

/** The last `n` COMPLETE months, whole: the first of the month `n` back
 * through the last day of last month — what every "N months" means (backend
 * `domain.dates.ReportWindow`). "Last 3 Months" was the running month and
 * the two before, through today, so its every figure mixed in a partial
 * month. */
export function lastMonthsWindow(n: number): { start: string; end: string } {
  return { start: monthsAgoStartISO(n), end: lastMonthWindow().end }
}
