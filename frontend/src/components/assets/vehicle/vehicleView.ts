/**
 * What a car's page draws from its online readings, as pure functions of
 * the served data (api/vehicleValues.ts). The range and its best case are
 * the server's (`daily_range`); nothing here picks or averages a figure.
 */
import type { ValuePoint } from '../../../api/propertyValues'
import type { RangePoint, VehicleProfile, VehicleProfileUpdate } from '../../../api/vehicleValues'
import type { Fact } from '../../ui'
import { dayToTime } from '../../../utils/dates'
import { upperFirst } from '../../../utils/upperFirst'

/** "2019 Toyota Camry", as the person wrote the names. */
export function carName(p: Pick<VehicleProfile, 'year' | 'make' | 'model'>): string {
  return `${p.year} ${p.make} ${p.model}`
}

const HP_PER_KW = 1.341

/** "petrol" → "Petrol", "all wheel drive" → "All wheel drive": CarAPI's
 *  lower-case words, as labels. A code of three letters or fewer ("awd",
 *  "suv") reads in capitals. */
function word(raw: string): string {
  return raw.length <= 3 ? raw.toUpperCase() : upperFirst(raw)
}

/**
 * The facts a VIN decode gave, for the car's Details tab: the VIN itself,
 * then whatever the decode knew. Nothing for a car named by year, make and
 * model.
 */
export function decodedFacts(p: Pick<VehicleProfile, 'vin' | 'fuel' | 'decoded'>): Fact[] {
  if (!p.vin) return []
  const d = p.decoded ?? {}
  const out: Fact[] = [{ label: 'VIN', value: p.vin }]
  if (p.fuel) out.push({ label: 'Fuel', value: word(p.fuel) })
  if (d.engine_kw) {
    out.push({
      label: 'Engine',
      value: `${d.engine_kw} kW · ${Math.round(d.engine_kw * HP_PER_KW)} hp`,
    })
  }
  if (d.transmission) out.push({ label: 'Transmission', value: word(d.transmission) })
  if (d.body) out.push({ label: 'Body', value: word(d.body) })
  if (d.drivetrain) out.push({ label: 'Drivetrain', value: word(d.drivetrain) })
  if (d.color) out.push({ label: 'Colour', value: word(d.color) })
  if (d.made_in) out.push({ label: 'Made in', value: d.made_in })
  return out
}

/** The car's newest range, or null before its first check. */
export function latestRange(range: RangePoint[]): RangePoint | null {
  return range.reduce<RangePoint | null>((a, b) => (a === null || b.date > a.date ? b : a), null)
}

/**
 * The facts over the car's chart: the best case, which is what is recorded
 * and counted in net worth, and the range it tops — left out when only one
 * figure landed or both agreed. Nothing before the first check.
 */
export function rangeFacts(r: RangePoint | null, money: (n: number) => string): Fact[] {
  if (r === null) return []
  const best = { label: 'Best case', value: money(r.high) }
  if (r.low === r.high) return [best]
  return [best, { label: 'Range', value: `${money(r.low)}–${money(r.high)}` }]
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

/** What the asset dialog's car fields hold, as typed. */
export interface CarDraft {
  naming: 'vin' | 'names'
  vin: string
  year: string
  make: string
  model: string
  miles: string
  track: boolean
}

type CarUpdate = { body: VehicleProfileUpdate } | { problem: string } | null
type Common = Pick<VehicleProfileUpdate, 'odometer_miles' | 'odometer_on' | 'enabled'>

/** The mileage typed: a whole number of miles, nothing, or not a mileage. */
function typedMiles(raw: string): number | null | undefined {
  if (raw.trim() === '') return null
  const miles = Number(raw.replace(/,/g, ''))
  return Number.isInteger(miles) && miles >= 0 ? miles : undefined
}

function byVin(vin: string, car: VehicleProfile | null, common: Common, same: boolean): CarUpdate {
  // Nothing written: the car is simply not read.
  if (vin === '')
    return car ? { problem: 'Give the VIN, or name it by year, make and model' } : null
  if (same && vin === car?.vin) return null
  return { body: { vin, ...common } }
}

function byNames(
  names: string[],
  car: VehicleProfile | null,
  common: Common,
  same: boolean
): CarUpdate {
  if (!car && names.every((v) => v === '')) return null
  if (names.some((v) => v === '')) {
    return { problem: 'Give the year, make and model to read its value' }
  }
  const [year, make, model] = [Number(names[0]), names[1], names[2]]
  const unchanged =
    !!car && !car.vin && year === car.year && make === car.make && model === car.model
  if (same && unchanged) return null
  return { body: { year, make, model, ...common } }
}

/**
 * What saving the car fields sends: the body, nothing (nothing new to
 * say), or why it cannot be saved. Whether a VIN is one is the server's to
 * say (`domain/vin.py`); here only the empty and the unchanged are judged.
 */
export function carUpdate(draft: CarDraft, car: VehicleProfile | null, today: string): CarUpdate {
  const miles = typedMiles(draft.miles)
  if (miles === undefined) return { problem: 'Mileage is a whole number of miles' }
  const keepsDay = !!car && miles === car.odometer_miles
  const common: Common = {
    odometer_miles: miles,
    // The mileage is as of the day it was typed; unchanged, it keeps its day.
    odometer_on: keepsDay ? (car.odometer_on ?? today) : today,
    enabled: draft.track,
  }
  const same = keepsDay && draft.track === car.enabled
  return draft.naming === 'vin'
    ? byVin(draft.vin.trim(), car, common, same)
    : byNames(
        [draft.year, draft.make, draft.model].map((v) => v.trim()),
        car,
        common,
        same
      )
}
