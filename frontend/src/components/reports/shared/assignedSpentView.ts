/** Pure presentation for the assigned / spent / available chart: every figure
 *  is served. */

/** One bar's figures. */
export interface SpentRow {
  /** The axis value, unique in the chart. */
  key: string
  /** What the tooltip calls it. */
  label: string
  /** Still running: drawn lighter. */
  partial: boolean
  assigned: number
  spent: number
  /** What the envelope went short by; 0 when it did not. */
  over: number
  /** Null for an income category, which holds no money. */
  available: number | null
}

export interface SpentBar extends SpentRow {
  /** The bar's two parts, which add up to what was spent: what the envelope
   *  covered, and the part it did not. */
  within: number
  overPart: number
}

/** The chart's bars. An envelope can also go short by moving money out, so
 *  the red part is never drawn taller than the spending. */
export function spentBars(rows: readonly SpentRow[]): SpentBar[] {
  return rows.map((r) => {
    const overPart = Math.min(r.over, Math.max(r.spent, 0))
    return { ...r, overPart, within: r.spent - overPart }
  })
}

/** What an envelope ended a month short by: its Available below zero. */
export function shortBy(available: number | null): number {
  return available !== null && available < 0 ? -available : 0
}
