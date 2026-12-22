/**
 * How the Dispensable report reads its served figures. Pure: every number
 * arrived in the response (`services/dispensable.py`), and this only pairs
 * each one with its change against the window before and words it.
 *
 * No verdicts. A change is a signed figure in the colour of its direction —
 * spending less is good news — and nothing else (`metricDelta.ts`).
 */
import type { DispensableReport } from '../../../types'
import { signedMoney } from '../../../utils/money'
import { TONE_TEXT, type Tone } from '../../ui/tones'
import { deltaTone, type DeltaTone, type GoodDirection } from '../metricDelta'
import { spendingDelta } from '../overviewMetrics'

/** Every figure here is spending or a count of purchases: lower is better. */
const GOOD: GoodDirection = 'down'

/** The label printed beside each card's change. */
export const DELTA_LABEL = 'vs before'

export interface DispensableMetric {
  label: string
  value: string
  sub: string
  /** Null with no window before, or nothing in it to compare against. */
  delta: { value: number; label: string; good: GoodDirection } | null
}

/** The percentage change against the window before. Null when there is no
 *  window before (`previous` served null) or it came to nothing —
 *  `spendingDelta`'s rule, so a rise from zero is not "+∞%". */
export function changeFrom(current: number, previous: number | null | undefined): number | null {
  if (previous === null || previous === undefined) return null
  return spendingDelta(current, previous)
}

function delta(current: number, previous: number | null | undefined) {
  const value = changeFrom(current, previous)
  return value === null ? null : { value, label: DELTA_LABEL, good: GOOD }
}

/** The four cards, in reading order: what it came to, how many purchases,
 *  how many were small, and the year it adds up to at this rate.
 *
 *  `rule` formats the small-purchase limit, unmasked: it is a fixed rule the
 *  app sets, not the budget's data, and "Under $••••" named no card. */
export function dispensableMetrics(
  data: DispensableReport,
  money: (n: number) => string,
  rule: (n: number) => string
): DispensableMetric[] {
  const { current, previous } = data
  return [
    {
      label: 'Spent',
      value: money(current.total),
      sub: previous ? `${money(previous.total)} the window before` : 'No window before to compare',
      delta: delta(current.total, previous?.total),
    },
    {
      label: 'Purchases',
      value: String(current.purchases),
      sub:
        current.average_purchase === null
          ? 'None in this range'
          : `${money(current.average_purchase)} on average`,
      delta: delta(current.purchases, previous?.purchases),
    },
    {
      label: `Under ${rule(data.small_purchase_limit)}`,
      value: String(current.small_count),
      sub: `${money(current.small_total)} in small purchases`,
      delta: delta(current.small_count, previous?.small_count),
    },
    {
      // The windows are equal in length, so the pace moves exactly as the
      // total does: the same change, not a second one.
      label: 'Over a year',
      value: money(data.yearly_pace),
      sub: 'At this range’s rate',
      delta: delta(current.total, previous?.total),
    },
  ]
}

export interface CategoryRow {
  id: string
  name: string
  group: string
  total: number
  purchases: number
  /** What it changed by, in money: "+$12.00". Null with no window before. */
  change: string | null
  tone: DeltaTone
}

/** One row per category, the server's order (most spent first). */
export function categoryRows(data: DispensableReport, money: (n: number) => string): CategoryRow[] {
  return data.categories.map((c) => {
    const moved = c.previous_total === null ? null : c.total - c.previous_total
    return {
      id: c.category_id,
      name: c.name,
      group: c.group_name,
      total: c.total,
      purchases: c.purchases,
      change: moved === null ? null : signedMoney(moved, money),
      tone: moved === null ? 'neutral' : deltaTone(moved, GOOD),
    }
  })
}

export interface MonthBar {
  month: string
  total: number
  /** The month overlaps the range the cards read. */
  inRange: boolean
  partial: boolean
}

/** The twelve bars, each marked by whether the range covers any of it. */
export function monthBars(data: DispensableReport): MonthBar[] {
  const first = data.start_date.slice(0, 7)
  const last = data.end_date.slice(0, 7)
  return data.monthly.map((m) => {
    const ym = m.month.slice(0, 7)
    return {
      month: m.month,
      total: m.total,
      inRange: ym >= first && ym <= last,
      partial: m.partial,
    }
  })
}

const STATUS: Record<DeltaTone, Tone> = { good: 'positive', bad: 'negative', neutral: 'neutral' }

/** A change's text colour: the status tone its direction means. */
export function toneClass(tone: DeltaTone): string {
  return TONE_TEXT[STATUS[tone]]
}

/** CSV/JSON rows: each category, then each repeat payee. */
export function exportRows(data: DispensableReport): Record<string, string | number>[] {
  return [
    ...data.categories.map((c) => ({
      kind: 'category',
      name: c.name,
      group: c.group_name,
      purchases: c.purchases,
      total: c.total,
      previous_total: c.previous_total ?? '',
    })),
    ...data.repeat_payees.map((p) => ({
      kind: 'repeat payee',
      name: p.name,
      group: '',
      purchases: p.purchases,
      total: p.total,
      previous_total: '',
    })),
  ]
}
