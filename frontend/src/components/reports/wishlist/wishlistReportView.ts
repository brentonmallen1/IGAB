import type { WishlistOutcome, WishlistReport } from '../../../types'
import { boughtFigure, notSpentFigure, things } from '../../wishlist/wishCopy'

/**
 * The Wishlist report's words, from served facts alone. Every figure is the
 * server's (`guide.wishlist.wishlist_figures` and `report_series`, at the
 * price now); this only words and arranges them, so the report and the
 * wishlist page — which words the same figures through `wishCopy` — cannot
 * count one item two ways.
 */

type Money = (amount: number) => string

export interface MetricText {
  label: string
  value: string
  sub: string
}

/** The four cards, in the Report board's order: not spent, bought only after
 *  the cool-off, still waiting, days from adding to buying. */
export function reportMetrics(
  report: Pick<WishlistReport, 'figures' | 'cooling_days'>,
  money: Money
): MetricText[] {
  const f = report.figures
  const w = f.waiting
  const notSpent = notSpentFigure(f, money)
  const bought = boughtFigure(f, { inWindow: false })
  return [
    {
      label: 'Not spent',
      value: notSpent.value,
      sub: f.let_go_count === 0 ? 'nothing let go yet' : `${things(f.let_go_count)} let go`,
    },
    {
      label: 'Bought only after the cool-off',
      value: bought.value,
      sub:
        f.bought_count === 0
          ? 'nothing bought yet'
          : `${money(f.bought_total)} spent on ${things(f.bought_count)}`,
    },
    {
      label: 'Still waiting',
      value: things(w.count),
      sub:
        w.count === 0
          ? 'nothing on the list'
          : `${money(w.total)} · ${w.past_cooling} past ${w.past_cooling === 1 ? 'its' : 'their'} cool-off`,
    },
    {
      label: 'Days from adding to buying',
      // None, not zero: an average of no purchases is not "same day".
      value: f.average_days === null ? '—' : `${f.average_days} average`,
      sub:
        f.shortest && f.longest
          ? `shortest ${f.shortest.days} · longest ${f.longest.days} · cool-off ${report.cooling_days}`
          : `nothing bought · cool-off ${report.cooling_days}`,
    },
  ]
}

/** Whether the report has anything to show: a new wishlist has nothing
 *  ended and nothing waiting. */
export function isEmptyReport(report: Pick<WishlistReport, 'figures'>): boolean {
  const f = report.figures
  return f.bought_count === 0 && f.let_go_count === 0 && f.waiting.count === 0
}

export interface ChartPoint {
  month: string
  total: number
  /** The month's let-go items, "Espresso machine $449", for the tooltip. */
  items: string[]
}

/** The cumulative step line's points, a month each, as served. */
export function chartPoints(cumulative: WishlistReport['cumulative'], money: Money): ChartPoint[] {
  return cumulative.map((p) => ({
    month: p.month,
    total: p.cumulative,
    items: p.let_go.map((i) => `${i.name} ${money(i.price)}`),
  }))
}

/** Under the month in the chart's tooltip, a line each. */
export function monthItemLines(point: ChartPoint): string[] {
  return point.items.length ? point.items : ['Nothing let go this month']
}

/** Under a let-go item's name: "during the cool-off" or "after waiting it
 *  out" — served (`waited_out`), only worded here. */
export function letGoWhen(waitedOut: boolean): string {
  return waitedOut ? 'after waiting it out' : 'during the cool-off'
}

/** Not spent by whose, each as a share of the largest — the bar's length.
 *  Largest first, as served. */
export function whoseShares(
  rows: WishlistReport['by_whose'],
  ownerName: (id: string | null) => string
): { key: string; name: string; total: number; share: number }[] {
  const most = Math.max(0, ...rows.map((r) => r.total))
  return rows.map((r) => ({
    key: r.owner_user_id ?? 'household',
    name: ownerName(r.owner_user_id),
    total: r.total,
    share: most > 0 ? r.total / most : 0,
  }))
}

const OUTCOME_LABEL: Record<WishlistOutcome, string> = {
  let_go_during_cooling: 'Let go during the cool-off',
  let_go_after_cooling: 'Waited it out, then let go',
  bought_after_cooling: 'Waited it out, then bought',
  bought_during_cooling: 'Bought before the cool-off ended',
  still_cooling: 'Still in the cool-off',
  still_wanted: 'Past the cool-off, still waiting',
}

/** The Report board's order: let go first (what the wait saved), then
 *  bought, then what is still waiting. */
const OUTCOME_ORDER: WishlistOutcome[] = [
  'let_go_during_cooling',
  'let_go_after_cooling',
  'bought_after_cooling',
  'bought_during_cooling',
  'still_cooling',
  'still_wanted',
]

/** How each one ended, every outcome present, worded. */
export function outcomeRows(
  outcomes: WishlistReport['outcomes']
): { key: WishlistOutcome; label: string; count: number }[] {
  const count = new Map(outcomes.map((o) => [o.key, o.count]))
  return OUTCOME_ORDER.map((key) => ({
    key,
    label: OUTCOME_LABEL[key],
    count: count.get(key) ?? 0,
  }))
}

/** The let-go list as the export writes it: one row per item, amounts as
 *  numbers and days as ISO dates, so a spreadsheet can add and sort them. */
export function exportRows(
  report: Pick<WishlistReport, 'let_go'>,
  ownerName: (id: string | null) => string
): Record<string, string | number | null>[] {
  return report.let_go.map((r) => ({
    item: r.name,
    whose: ownerName(r.owner_user_id),
    let_go_on: r.let_go_on,
    when: r.waited_out ? 'after the cool-off' : 'during the cool-off',
    not_spent: r.price,
    why: r.reason ?? '',
  }))
}

/** What the window covers, for the empty state. */
export function emptyLine(range: WishlistReport['range']): string {
  return range === 'year'
    ? 'Nothing on the wishlist has been bought or let go this year, and nothing is waiting.'
    : 'Nothing on the wishlist yet. Add something you want, and this fills in as you wait on it.'
}

/** "a 30-day cool-off" — the household's usual, in the info panel. */
export function coolOffWords(coolingDays: number): string {
  return coolingDays === 0 ? 'no cool-off' : `a ${coolingDays}-day cool-off`
}
