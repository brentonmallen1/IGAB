import type { NetWorthReport } from '../../../types'

/**
 * The Net Worth report's sentences about figures nobody's ledger adds up.
 * Pure, and takes the page's formatters, so each branch is a one-line test.
 */

type Stated = NetWorthReport['stated_values'][number]
type ReportAsset = NetWorthReport['assets'][number]
type Stale = NetWorthReport['stale_balances'][number]

function asOf(date: string | null, formatDate: (d: string) => string): string {
  return date ? `as of ${formatDate(date)}` : '(no date recorded)'
}

/**
 * "Assets include $310,000 of stated value — Maple St House as of Sep 2,
 * 2026." A stated value is a claim with a date, and the one that moves net
 * worth up; the footnote named the total and not when any of it was true.
 * Null when there is none of `kind`.
 */
export function statedNote(
  values: Stated[],
  kind: Stated['kind'],
  formatMoney: (n: number) => string,
  formatDate: (d: string) => string
): string | null {
  const mine = values.filter((v) => v.kind === kind)
  if (mine.length === 0) return null
  const total = formatMoney(mine.reduce((sum, v) => sum + v.value, 0))
  const each = mine.map((v) => `${v.name} ${asOf(v.as_of, formatDate)}`).join('; ')
  return kind === 'stated_asset'
    ? `Assets include ${total} of stated value, with no account behind it — ${each}.`
    : `Liabilities include ${total} of debt tracked by hand, with no account behind it — ${each}.`
}

/**
 * The balances in today's net worth that have not moved in the served
 * threshold, oldest first as served: their lines are flat because nothing
 * updated them, not because nothing changed. Null when there are none.
 */
export function staleNote(
  stale: Stale[],
  days: number,
  formatDate: (d: string) => string
): string | null {
  if (stale.length === 0) return null
  const each = stale
    .map(
      (s) =>
        `${s.name} (${s.last_changed ? `last moved ${formatDate(s.last_changed)}` : 'no date recorded'})`
    )
    .join(', ')
  return `Unchanged for ${days}+ days, so flat on the chart because nothing updated ${stale.length === 1 ? 'it' : 'them'}: ${each}.`
}

/**
 * The Assets picker: every served asset as an option, and the ones counted
 * as selected — or none selected while everything counts, which the picker
 * shows as "All". Choosing none, or every one, counts everything.
 */
export function assetPicker(assets: ReportAsset[]): {
  options: { id: string; label: string }[]
  selectedIds: string[]
} {
  const leftOut = assets.some((a) => !a.counted)
  return {
    options: assets.map((a) => ({ id: a.id, label: a.name })),
    selectedIds: leftOut ? assets.filter((a) => a.counted).map((a) => a.id) : [],
  }
}

/** What to leave out after the picker chose `chosen`: the rest, or nothing
 *  when it chose none. */
export function leftOutAfter(chosen: string[], assets: ReportAsset[]): string[] {
  if (chosen.length === 0) return []
  return assets.filter((a) => !chosen.includes(a.id)).map((a) => a.id)
}

/** "Leaves out Cedar Wagon." — null when everything counts. */
export function leftOutNote(assets: ReportAsset[]): string | null {
  const names = assets.filter((a) => !a.counted).map((a) => a.name)
  if (names.length === 0) return null
  return `Leaves out ${names.join(', ')}.`
}
