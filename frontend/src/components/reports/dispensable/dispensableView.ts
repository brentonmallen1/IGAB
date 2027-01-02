/**
 * How the Dispensable report reads its served figures. Pure: every number
 * arrived in the response (`services/dispensable.py`), and this only orders,
 * filters and words them, and folds months into years.
 *
 * No verdicts in words. A change is a signed figure in the colour of its
 * direction, and over is the amount the envelopes went short by.
 */
import type {
  DispensableCategory,
  DispensablePayee,
  DispensablePurchase,
  DispensableReport,
} from '../../../types'
import { TONE_TEXT, type Tone } from '../../ui/tones'
import { deltaTone, type DeltaTone, type GoodDirection } from '../metricDelta'
import { spendingDelta } from '../overviewMetrics'

/** Every change here is in spending: lower is better. */
const GOOD: GoodDirection = 'down'

/** The label printed beside a change. */
export const DELTA_LABEL = 'vs before'

/** A name for the rows that carry no payee. */
export const NO_PAYEE = 'No payee'

/** Past two years a month is a sliver on the chart and a hundred rows under
 *  it, so a longer range reads by year. */
export const MONTHS_BEFORE_YEARS = 24

/** How many purchases or payees a list opens with, and how many more a press
 *  of Show more adds. */
export const LIST_FIRST = 25
export const LIST_MORE = 100

export interface DispensableMetric {
  label: string
  value: string
  sub: string
  /** Null with no window before, or nothing in it to compare against. */
  delta: { value: number; label: string; good: GoodDirection } | null
  warning: boolean
}

/** The percentage change against the window before. Null when there is no
 *  window before (`previous` served null) or it came to nothing —
 *  `spendingDelta`'s rule, so a rise from zero is not "+∞%". */
export function changeFrom(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined) return null
  return spendingDelta(current, previous)
}

function count(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? '' : 's'}`
}

/** The four figures over every tab: what it came to, what was set aside and
 *  is available now, how far past that it went, and the usual month. */
export function dispensableMetrics(
  data: DispensableReport,
  money: (n: number) => string,
  monthName: (iso: string) => string
): DispensableMetric[] {
  const { current, previous } = data
  const last = data.monthly.at(-1)
  const available =
    last === undefined || last.partial
      ? `${money(data.left)} available now`
      : `${money(data.left)} available at the end of ${monthName(last.month)}`
  const change = changeFrom(current.total, previous?.total)
  const bought = count(current.purchases, 'purchase')
  return [
    {
      label: 'Spent',
      value: money(current.total),
      sub: current.refunds > 0 ? `${bought}, ${count(current.refunds, 'refund')}` : bought,
      delta: null,
      warning: false,
    },
    {
      label: 'Assigned',
      value: money(data.assigned),
      sub: available,
      delta: null,
      warning: false,
    },
    {
      label: 'Over by',
      value: money(data.over),
      sub: `Over in ${data.months_over} of ${count(data.monthly.length, 'month')}`,
      delta: null,
      warning: data.over > 0,
    },
    {
      label: 'Average month',
      value: data.average_month === null ? '—' : money(data.average_month),
      sub: data.average_month === null ? 'No full month yet' : 'Full months only',
      // The windows are equal in length, so the average moves as the total does.
      delta: change === null ? null : { value: change, label: DELTA_LABEL, good: GOOD },
      warning: false,
    },
  ]
}

export interface Change {
  /** "+12%"; an em dash with nothing to compare against. */
  text: string
  tone: DeltaTone
}

export function changeCell(current: number, previous: number | null): Change {
  const value = changeFrom(current, previous)
  if (value === null) return { text: '—', tone: 'neutral' }
  const rounded = Math.round(value)
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : ''
  return { text: `${sign}${Math.abs(rounded)}%`, tone: deltaTone(rounded, GOOD) }
}

/** One month, or one year of a long range. */
export interface Period {
  kind: 'month' | 'year'
  /** The month's first day, or the year ("2026"). */
  key: string
  start: string
  end: string
  total: number
  purchases: number
  assigned: number
  left: number
  over: number
  /** Still running: its figures are so far. */
  partial: boolean
  estimated: boolean
}

function lastDay(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${month.slice(0, 7)}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
}

/** The range by month, or by year past `MONTHS_BEFORE_YEARS`, oldest first.
 *
 *  A year adds its months up, except for what is available: that is a running
 *  balance, so a year's is its last month's. */
export function periods(data: DispensableReport): Period[] {
  const months = data.monthly.map((m): Period => {
    const end = lastDay(m.month)
    return {
      ...m,
      kind: 'month',
      key: m.month,
      start: m.month,
      end: end > data.end_date ? data.end_date : end,
    }
  })
  if (months.length <= MONTHS_BEFORE_YEARS) return months
  const years = new Map<string, Period>()
  for (const m of months) {
    const key = m.start.slice(0, 4)
    const y = years.get(key)
    if (!y) {
      years.set(key, { ...m, kind: 'year', key })
      continue
    }
    y.total += m.total
    y.purchases += m.purchases
    y.assigned += m.assigned
    y.over += m.over
    y.left = m.left
    y.end = m.end
    y.partial = m.partial
    y.estimated ||= m.estimated
  }
  return [...years.values()]
}

export interface PeriodBar extends Period {
  /** The bar's two parts, which add up to what was spent: what the envelopes
   *  covered, and the part they did not. */
  within: number
  overPart: number
}

/** The chart's bars. An envelope can also go short by moving money out, so
 *  the red part is never drawn taller than the spending. */
export function periodBars(rows: Period[]): PeriodBar[] {
  return rows.map((p) => {
    const overPart = Math.min(p.over, Math.max(p.total, 0))
    return { ...p, overPart, within: p.total - overPart }
  })
}

export type PurchaseOrder = 'largest' | 'newest'

export interface PurchaseRow extends DispensablePurchase {
  /** What this purchase and those above it are of the whole list, 0–100. */
  runningShare: number
}

/** The purchases that match, in the order asked for. Search reads the payee,
 *  the memo and the category. */
export function purchaseRows(
  purchases: DispensablePurchase[],
  { search, categoryId, order }: { search: string; categoryId: string; order: PurchaseOrder }
): PurchaseRow[] {
  const wanted = search.trim().toLowerCase()
  const found = purchases.filter(
    (p) =>
      (!categoryId || p.category_ids.includes(categoryId)) &&
      (!wanted ||
        [p.payee_name, p.memo, ...p.category_names].some((t) => t?.toLowerCase().includes(wanted)))
  )
  // The server's order is largest first; ties keep it under either order.
  if (order === 'newest') found.sort((a, b) => b.date.localeCompare(a.date))
  const whole = found.reduce((sum, p) => sum + p.amount, 0)
  let running = 0
  return found.map((p) => {
    running += p.amount
    return { ...p, runningShare: (running / whole) * 100 }
  })
}

export type PayeeOrder = 'spent' | 'often'

/** The payees, most spent first (the server's order) or most often. */
export function payeeRows(payees: DispensablePayee[], order: PayeeOrder): DispensablePayee[] {
  if (order === 'spent') return payees
  return [...payees].sort((a, b) => b.purchases - a.purchases || b.total - a.total)
}

/** What part of the spending this is, 0–1. A payee that gave back more than
 *  it took has no share. */
export function shareOf(total: number, whole: number): number {
  return whole > 0 ? Math.max(0, total / whole) : 0
}

/** The categories a purchase can be filtered by: those that have one. */
export function purchaseCategories(data: DispensableReport): DispensableCategory[] {
  return data.categories.filter((c) => c.purchases > 0)
}

const STATUS: Record<DeltaTone, Tone> = { good: 'positive', bad: 'negative', neutral: 'neutral' }

/** A change's text colour: the status tone its direction means. */
export function toneClass(tone: DeltaTone): string {
  return TONE_TEXT[STATUS[tone]]
}

export type DispensableTab = 'overview' | 'purchases' | 'payees' | 'categories'

/** CSV/JSON rows for the tab on screen: what it lists, all of it. */
export function exportRows(
  data: DispensableReport,
  tab: DispensableTab
): Record<string, string | number>[] {
  switch (tab) {
    case 'overview':
      return data.monthly.map((m) => ({
        month: m.month,
        spent: m.total,
        purchases: m.purchases,
        assigned: m.assigned,
        available: m.left,
        over: m.over,
      }))
    case 'purchases':
      return data.purchases.map((p) => ({
        date: p.date,
        payee: p.payee_name ?? '',
        memo: p.memo ?? '',
        category: p.category_names.join(', '),
        amount: p.amount,
      }))
    case 'payees':
      return data.payees.map((p) => ({
        payee: p.name ?? '',
        purchases: p.purchases,
        average: p.average_purchase ?? '',
        spent: p.total,
        previous_spent: p.previous_total ?? '',
      }))
    case 'categories':
      return data.categories.map((c) => ({
        category: c.name,
        group: c.group_name,
        spent: c.total,
        purchases: c.purchases,
        assigned: c.assigned,
        available: c.left ?? '',
        over: c.over,
        previous_spent: c.previous_total ?? '',
      }))
  }
}
