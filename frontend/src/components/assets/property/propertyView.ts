/**
 * What a house's page draws from its online readings, as pure functions of
 * the served data (api/propertyValues.ts). Every figure is the server's: the
 * blended lines come served, and nothing here averages, ranks or judges an
 * estimate. What is decided here is only presentation — which window of
 * time is shown, which sale events get a marker, and in what order and
 * colour the estimators are listed.
 */
import type {
  BlendMethod,
  EstimatorSeries,
  PriceEvent,
  PropertyReadings,
  ValuePoint,
} from '../../../api/propertyValues'

export type ChartRange = '1y' | '5y' | '10y'

export const CHART_RANGES: { value: ChartRange; label: string; years: number }[] = [
  { value: '1y', label: '1Y', years: 1 },
  { value: '5y', label: '5Y', years: 5 },
  { value: '10y', label: '10Y', years: 10 },
]

/** The chart's data keys for the lines that are not an estimator. */
export const BLEND_KEY: Record<BlendMethod, string> = { median: 'blend:median', mean: 'blend:mean' }
export const RECORDED_KEY = 'recorded'

export const BLEND_LABEL: Record<BlendMethod, string> = { median: 'Median', mean: 'Mean' }

/** Midnight UTC of an ISO day: the chart's x. UTC both ways, so a day never
 *  slides across a timezone boundary on its way to a tick. */
export function dayToTime(day: string): number {
  return Date.parse(`${day}T00:00:00Z`)
}

export function timeToDay(t: number): string {
  const d = new Date(t)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

/** The first day the range shows: `years` before `today`. */
export function rangeStart(today: string, range: ChartRange): string {
  const years = CHART_RANGES.find((r) => r.value === range)!.years
  const [y, m, d] = today.split('-').map(Number)
  // Feb 29 a leap year back lands on Mar 1, which is still inside the window.
  return timeToDay(Date.UTC(y - years, m - 1, d))
}

/** The value series (not rent), in the served estimator order so each keeps
 *  its colour whichever others are present. Unknown estimators go last. */
export function valueSeries(readings: PropertyReadings, order: string[]): EstimatorSeries[] {
  const rank = (e: string) => {
    const i = order.indexOf(e)
    return i < 0 ? order.length : i
  }
  return readings.series
    .filter((s) => s.kind === 'value' && s.points.length > 0)
    .sort((a, b) => rank(a.estimator) - rank(b.estimator))
}

export function rentSeries(readings: PropertyReadings): EstimatorSeries[] {
  return readings.series.filter((s) => s.kind === 'rent' && s.points.length > 0)
}

/** The colour slot for an estimator: its place in the served order. */
export function estimatorSlot(estimator: string, order: string[]): number {
  const i = order.indexOf(estimator)
  return i < 0 ? order.length : i
}

export interface ChartRow {
  t: number
  [key: string]: number | null
}

/**
 * One row per day anything has a point on, from `from` on. A line with no
 * point that day reads null and is drawn across (`connectNulls`), so a
 * monthly series and a daily one share an axis without either stepping to
 * zero.
 */
export function chartRows(
  series: EstimatorSeries[],
  blends: Record<BlendMethod, ValuePoint[]>,
  recorded: ValuePoint[],
  from: string
): ChartRow[] {
  const rows = new Map<string, ChartRow>()
  const put = (key: string, points: ValuePoint[]) => {
    for (const p of points) {
      if (p.date < from) continue
      let row = rows.get(p.date)
      if (!row) {
        row = { t: dayToTime(p.date) }
        rows.set(p.date, row)
      }
      row[key] = p.value
    }
  }
  for (const s of series) put(s.estimator, s.points)
  for (const m of Object.keys(blends) as BlendMethod[]) put(BLEND_KEY[m], blends[m])
  put(RECORDED_KEY, recorded)
  return [...rows.values()].sort((a, b) => a.t - b.t)
}

/**
 * Where the x axis is labelled: each quarter's first day across one year,
 * each January otherwise. Only ticks inside [from, today].
 */
export function rangeTicks(from: string, today: string, range: ChartRange): number[] {
  const ticks: number[] = []
  const step = range === '1y' ? 3 : 12
  // From January of the first year, in steps that divide a year, keeping
  // only the starts inside the window.
  let y = Number(from.slice(0, 4))
  let m = 0
  for (;;) {
    const day = timeToDay(Date.UTC(y, m, 1))
    if (day > today) break
    if (day >= from) ticks.push(dayToTime(day))
    m += step
    if (m >= 12) {
      y += 1
      m -= 12
    }
  }
  return ticks
}

/** The sale events the chart marks. A price change or a rental listing is
 *  history, kept in the Sale history tab, but not a marker. */
export type MarkerKind = 'listed' | 'pending' | 'sold' | 'removed'

export const MARKER_LABEL: Record<MarkerKind, string> = {
  listed: 'Listed',
  pending: 'Pending',
  sold: 'Sold',
  removed: 'Removed',
}

/**
 * Which marker a site's event name is, or null. The sites spell one event
 * several ways — "Listed for sale", "Listed For Sale", "For Sale", "Listed";
 * "Listing removed", "ListingRemoved", "Off Market" — so the name is read
 * with its case and spacing taken out.
 */
export function markerKind(event: string): MarkerKind | null {
  const e = event.toLowerCase().replace(/[^a-z]/g, '')
  if (e === 'sold') return 'sold'
  if (e.startsWith('pending') || e === 'contingent') return 'pending'
  if (e === 'listingremoved' || e === 'offmarket' || e === 'removed') return 'removed'
  if (e.includes('rent')) return null
  if (e === 'listed' || e === 'relisted' || e === 'forsale' || e === 'listedforsale') {
    return 'listed'
  }
  return null
}

export interface EventMarker {
  t: number
  date: string
  kind: MarkerKind
  price: number | null
}

/** Markers inside the window, oldest first. Two of one kind on one day
 *  (one site's history, read twice) are one marker. */
export function eventMarkers(history: PriceEvent[], from: string): EventMarker[] {
  const seen = new Set<string>()
  const out: EventMarker[] = []
  for (const e of history) {
    const kind = markerKind(e.event)
    if (kind === null || e.date < from) continue
    const key = `${e.date}:${kind}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ t: dayToTime(e.date), date: e.date, kind, price: e.price })
  }
  return out.sort((a, b) => a.t - b.t)
}

/** Rows of marker labels at most: past this, labels share a row. */
export const MAX_MARKER_ROWS = 3

/**
 * A marker label's row, 0 at the top: the first row whose last label is at
 * least `gap` back, so Listed, Pending and Sold weeks apart do not print over
 * each other. With every row crowded, the row whose last label is oldest.
 */
export function markerRows(markers: EventMarker[], gap: number): number[] {
  const lastOnRow: number[] = []
  return markers.map((m) => {
    let row = lastOnRow.findIndex((last) => m.t - last >= gap)
    if (row < 0 && lastOnRow.length < MAX_MARKER_ROWS) row = lastOnRow.length
    if (row < 0) row = lastOnRow.indexOf(Math.min(...lastOnRow))
    lastOnRow[row] = m.t
    return row
  })
}

export interface SourceRow {
  estimator: string
  label: string
  latest: ValuePoint
  /** The latest figure against the recorded blend's latest, as a fraction
   *  (−0.2 is a fifth under), or null without a blend. */
  vsBlend: number | null
}

/** Each estimator's newest figure, for the Sources tab. */
export function sourceRows(series: EstimatorSeries[], blend: ValuePoint[]): SourceRow[] {
  const blendLatest = blend.at(-1)?.value ?? null
  return series.map((s) => {
    const latest = s.points.reduce((a, b) => (b.date > a.date ? b : a))
    return {
      estimator: s.estimator,
      label: s.label,
      latest,
      vsBlend: blendLatest ? (latest.value - blendLatest) / blendLatest : null,
    }
  })
}

/** "SINGLE_FAMILY" → "Single family": the sites' enum, read as words. */
export function homeType(raw: string): string {
  const words = raw.replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
