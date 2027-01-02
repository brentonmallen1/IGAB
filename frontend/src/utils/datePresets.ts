import { today } from './dates'
import { lastMonthsWindow, lastMonthWindow, thisMonthWindow } from './dateWindow'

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
  'last-month' | 'this-month' | 'last-3' | 'last-6' | 'last-12' | 'year-to-date' | 'all-time'

export interface DateSpan {
  start: string
  end: string
}

/** What "All Time" starts from: the budget's own first month, which only the
 *  server knows. */
interface PresetContext {
  earliest: string
}

interface DatePreset {
  id: DatePresetId
  label: string
  span: (ctx: PresetContext) => DateSpan
}

/** In the order the picker draws them. "This Month so far" says it on the
 *  button: a month in progress is half a month, and every figure over it is
 *  month-to-date. "Last N Months" is N complete months. */
export const DATE_PRESETS: readonly DatePreset[] = [
  { id: 'last-month', label: 'Last Month', span: lastMonthWindow },
  { id: 'this-month', label: 'This Month so far', span: thisMonthWindow },
  { id: 'last-3', label: 'Last 3 Months', span: () => lastMonthsWindow(3) },
  { id: 'last-6', label: 'Last 6 Months', span: () => lastMonthsWindow(6) },
  { id: 'last-12', label: 'Last 12 Months', span: () => lastMonthsWindow(12) },
  {
    id: 'year-to-date',
    label: 'Year to Date',
    span: () => ({ start: `${today().slice(0, 4)}-01-01`, end: today() }),
  },
  {
    id: 'all-time',
    label: 'All Time',
    span: ({ earliest }) => ({ start: earliest, end: today() }),
  },
]

/** A stored preset's dates as of today, or the stored dates when none was
 *  chosen (or this build does not know the name). All Time keeps the start it
 *  was stored with. */
export function currentSpan(preset: unknown, stored: DateSpan): DateSpan {
  const found = DATE_PRESETS.find((p) => p.id === preset)
  return found ? found.span({ earliest: stored.start }) : stored
}

/** The preset a range is: the one that was chosen while its dates still say
 *  so, else the first whose dates match, else none (a custom range). */
export function presetFor(
  presets: readonly DatePreset[],
  chosen: DatePresetId | null,
  range: DateSpan,
  ctx: PresetContext
): DatePresetId | null {
  const matches = presets.filter((p) => {
    const { start, end } = p.span(ctx)
    return start === range.start && end === range.end
  })
  return (matches.find((p) => p.id === chosen) ?? matches[0])?.id ?? null
}
