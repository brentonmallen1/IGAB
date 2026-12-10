/**
 * What a car's page draws from its online readings, as pure functions of
 * the served data (api/vehicleValues.ts). The range and its best case are
 * the server's (`daily_range`); nothing here picks or averages a figure.
 */
import type { ValuePoint } from '../../../api/propertyValues'
import type { RangePoint, VehicleProfile } from '../../../api/vehicleValues'
import { dayToTime } from '../../../utils/dates'

/** "2019 Toyota Camry", as the person wrote the names. */
export function carName(p: Pick<VehicleProfile, 'year' | 'make' | 'model'>): string {
  return `${p.year} ${p.make} ${p.model}`
}

/** The car's newest range, or null before its first check. */
export function latestRange(range: RangePoint[]): RangePoint | null {
  return range.reduce<RangePoint | null>((a, b) => (a === null || b.date > a.date ? b : a), null)
}

/**
 * The headline over the car's chart: the best case, which is what is
 * recorded and counted in net worth, and the range it tops. One figure when
 * only one landed or both agreed.
 */
export function rangeHeadline(r: RangePoint, money: (n: number) => string): string {
  if (r.low === r.high) return `Best case ${money(r.high)}`
  return `Best case ${money(r.high)} · range ${money(r.low)}–${money(r.high)}`
}

export const BAND_KEY = 'band'
export const BEST_KEY = 'best'
export const LOW_KEY = 'low'
export const RECORDED_KEY = 'recorded'

export interface CarChartRow {
  t: number
  /** [low, high] — recharts draws an Area between the two. */
  [BAND_KEY]?: [number, number]
  [BEST_KEY]?: number
  [LOW_KEY]?: number
  [RECORDED_KEY]?: number
}

/**
 * One row per day the range or the register has a point. A register point
 * on a day nobody read (a typed value) has no band; recharts leaves the gap.
 */
export function carChartRows(range: RangePoint[], recorded: ValuePoint[]): CarChartRow[] {
  const rows = new Map<string, CarChartRow>()
  const row = (day: string) => {
    let r = rows.get(day)
    if (!r) {
      r = { t: dayToTime(day) }
      rows.set(day, r)
    }
    return r
  }
  for (const p of range) {
    const r = row(p.date)
    r[BAND_KEY] = [p.low, p.high]
    r[BEST_KEY] = p.high
    r[LOW_KEY] = p.low
  }
  for (const p of recorded) row(p.date)[RECORDED_KEY] = p.value
  return [...rows.values()].sort((a, b) => a.t - b.t)
}
