import { addMonths } from '../../../utils/dates'

/**
 * The month bulk categorize shows envelope balances for: the one month every
 * selected row is dated in, as "YYYY-MM-01". Null when the rows span months,
 * or when a selected row's date is not known (it is not among the loaded
 * rows) — an envelope has one Available per month, and a selection across
 * two has no single right figure to show, so the picker shows names only.
 */
export function selectionMonth(dates: readonly (string | undefined)[]): string | null {
  let month: string | null = null
  for (const date of dates) {
    if (!date) return null
    const m = addMonths(date, 0)
    if (month !== null && m !== month) return null
    month = m
  }
  return month
}
