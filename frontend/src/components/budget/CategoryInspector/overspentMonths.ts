/** How many complete months the category panel looks back. One number, so its
 *  two readers (History, Overspent last month) share one request. */
export const HISTORY_MONTHS = 6

interface HistoryMonth {
  partial_month: boolean
  /** Null where the envelope holds no money or the month cannot be read. */
  available: number | null
}

/** How many complete months an envelope ended below zero, out of how many
 *  have an ending to read. The running month has not ended, so it is neither. */
export function overspentMonths(months: HistoryMonth[]): { overspent: number; of: number } {
  const ended = months.filter((m) => !m.partial_month && m.available !== null)
  return { overspent: ended.filter((m) => Number(m.available) < 0).length, of: ended.length }
}
