import { monthsSpanned, today } from './dates'
import { lastMonthsWindow, lastMonthWindow, thisMonthWindow, yearToDate } from './dateWindow'

/**
 * The ranges the report date picker names.
 *
 * The chosen one is stored beside its dates (`ReportFilters.datePreset`),
 * because dates alone cannot say which button was pressed. On January 1,
 * "Year to Date" and "This Month so far" are the same one day, and the picker
 * lit whichever came first. And a range that ends today is a day old by
 * tomorrow: matched on dates it read as Custom on every later visit.
 */
export type DatePresetId =
  | 'last-month'
  | 'this-month'
  | 'last-3'
  | 'last-6'
  | 'last-12'
  | 'last-24'
  | 'last-36'
  | 'last-48'
  | 'last-60'
  | 'year-to-date'
  | 'all-time'

export interface DateSpan {
  start: string
  end: string
}

/** What "All Time" starts from: the budget's own first month, which only the
 *  server knows. */
interface PresetContext {
  earliest: string
}

export interface DatePreset {
  id: DatePresetId
  label: string
  /** N, for "Last N Months". */
  months?: number
  span: (ctx: PresetContext) => DateSpan
}

const lastMonths = (months: number): DatePreset => ({
  id: `last-${months}` as DatePresetId,
  label: `Last ${months} Months`,
  months,
  span: () => lastMonthsWindow(months),
})

/** In the order the picker draws them. "This Month so far" says it on the
 *  button: a month in progress is half a month, and every figure over it is
 *  month-to-date. "Last N Months" is N complete months. */
export const DATE_PRESETS: readonly DatePreset[] = [
  ...[3, 6, 12, 24, 36, 48, 60].map(lastMonths),
  {
    id: 'all-time',
    label: 'All Time',
    span: ({ earliest }) => ({ start: earliest, end: today() }),
  },
  { id: 'this-month', label: 'This Month so far', span: thisMonthWindow },
  { id: 'last-month', label: 'Last Month', span: lastMonthWindow },
  { id: 'year-to-date', label: 'Year to Date', span: yearToDate },
]

/** The fewest complete months a report drawn by the month can show. */
export const MIN_REPORT_MONTHS = 3

/** What a by-the-month report shows when it cannot draw the chosen period. */
export const MONTHS_FALLBACK = { id: 'last-12', months: 12 } as const

/** The server's ceiling (`MAX_REPORT_MONTHS`). */
const MAX_REPORT_MONTHS = 600

/** A stored preset's dates as of today, or the stored dates when none was
 *  chosen (or this build does not know the name). All Time keeps the start it
 *  was stored with. */
export function currentSpan(preset: unknown, stored: DateSpan): DateSpan {
  const found = DATE_PRESETS.find((p) => p.id === preset)
  return found ? found.span({ earliest: stored.start }) : stored
}

/** The preset a range is: the one that was chosen, else the first whose dates
 *  match, else none (a custom range). The choice is not checked against its
 *  dates: they are a day old past midnight until `followToday` moves them, and
 *  a "Last 12 Months" that read as Custom then sent every by-the-month report
 *  to its fallback. Typing a date clears the choice, so it never outlives one.
 *
 *  All Time is never guessed from dates, which would take any range ending
 *  today: its start is the budget's own, and only choosing it says so. */
export function presetFor(chosen: DatePresetId | null, range: DateSpan): DatePresetId | null {
  if (DATE_PRESETS.some((p) => p.id === chosen)) return chosen
  const ctx = { earliest: range.start }
  const match = DATE_PRESETS.find((p) => {
    if (p.id === 'all-time') return false
    const { start, end } = p.span(ctx)
    return start === range.start && end === range.end
  })
  return match?.id ?? null
}

/** The complete months, ending last month, that a by-the-month report asks the
 *  server for — or null for a period it cannot draw: one that ends anywhere
 *  else, or holds under three of them. `start` is where All Time begins. */
export function wholeMonths(id: DatePresetId | null, start: string): number | null {
  if (id === 'all-time') {
    // A budget too young for three still opens: the server starts at its
    // first month whatever it is asked for.
    return Math.min(Math.max(monthsSpanned(start, today()), MIN_REPORT_MONTHS), MAX_REPORT_MONTHS)
  }
  const months =
    id === 'year-to-date'
      ? Number(today().slice(5, 7)) - 1
      : (DATE_PRESETS.find((p) => p.id === id)?.months ?? 0)
  return months >= MIN_REPORT_MONTHS ? months : null
}
