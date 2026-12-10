import { describe, expect, it } from 'vitest'
import type { EstimatorSeries, PropertyReadings } from '../../../api/propertyValues'
import {
  netWorthStartNote,
  BLEND_KEY,
  RECORDED_KEY,
  chartRows,
  dayToTime,
  estimatorSlot,
  eventMarkers,
  homeType,
  markerRows,
  rangeStart,
  rangeTicks,
  sourceRows,
  timeToDay,
  valueSeries,
} from './propertyView'

const ORDER = ['zillow', 'redfin', 'quantarium', 'cotality', 'collateral']

function series(estimator: string, points: [string, number][], kind: 'value' | 'rent' = 'value') {
  return {
    estimator,
    label: estimator,
    kind,
    points: points.map(([date, value]) => ({ date, value })),
  } satisfies EstimatorSeries
}

function readings(s: EstimatorSeries[]): PropertyReadings {
  return {
    profile: null,
    series: s,
    blend: 'median',
    blends: { median: [], mean: [] },
    details: null,
    net_worth_start: null,
  }
}

describe('days and times', () => {
  it('round-trips a day through UTC, whatever the local zone', () => {
    expect(timeToDay(dayToTime('2026-12-09'))).toBe('2026-12-09')
  })

  it('starts a range whole years back', () => {
    expect(rangeStart('2026-12-09', '1y')).toBe('2025-12-09')
    expect(rangeStart('2026-12-09', '10y')).toBe('2016-12-09')
  })

  it('a leap day a year back lands inside the window', () => {
    expect(rangeStart('2028-02-29', '1y')).toBe('2027-03-01')
  })
})

describe('rangeTicks', () => {
  it('labels each January across several years', () => {
    const ticks = rangeTicks('2021-12-09', '2026-12-09', '5y').map(timeToDay)
    expect(ticks).toEqual(['2022-01-01', '2023-01-01', '2024-01-01', '2025-01-01', '2026-01-01'])
  })

  it('labels each quarter across one year', () => {
    const ticks = rangeTicks('2025-12-09', '2026-12-09', '1y').map(timeToDay)
    expect(ticks).toEqual(['2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01'])
  })

  it('keeps a start that falls on the first day of the window', () => {
    expect(rangeTicks('2026-01-01', '2026-03-01', '1y').map(timeToDay)).toEqual(['2026-01-01'])
  })
})

describe('valueSeries', () => {
  it('keeps value series in the served order, so colours do not move', () => {
    const r = readings([
      series('cotality', [['2026-12-01', 400000]]),
      series('zillow', [['2026-12-01', 512300]]),
      series('zillow', [['2026-12-01', 2600]], 'rent'),
      series('newcomer', [['2026-12-01', 1]]),
      series('redfin', []),
    ])
    expect(valueSeries(r, ORDER).map((s) => s.estimator)).toEqual([
      'zillow',
      'cotality',
      'newcomer',
    ])
    expect(estimatorSlot('cotality', ORDER)).toBe(3)
    expect(estimatorSlot('newcomer', ORDER)).toBe(5)
  })
})

describe('chartRows', () => {
  it('one row per day, each line under its own key, nothing before the window', () => {
    const rows = chartRows(
      [
        series('zillow', [
          ['2020-01-01', 400000],
          ['2026-11-01', 510000],
          ['2026-12-01', 512000],
        ]),
        series('redfin', [['2026-12-01', 504000]]),
      ],
      {
        median: [{ date: '2026-12-01', value: 508000 }],
        mean: [{ date: '2026-12-01', value: 508000 }],
      },
      [{ date: '2026-12-09', value: 508000 }],
      '2025-12-09'
    )
    expect(rows.map((r) => timeToDay(r.t))).toEqual(['2026-11-01', '2026-12-01', '2026-12-09'])
    expect(rows[0]).toEqual({ t: dayToTime('2026-11-01'), zillow: 510000 })
    expect(rows[1]).toMatchObject({
      zillow: 512000,
      redfin: 504000,
      [BLEND_KEY.median]: 508000,
      [BLEND_KEY.mean]: 508000,
    })
    expect(rows[2]).toEqual({ t: dayToTime('2026-12-09'), [RECORDED_KEY]: 508000 })
  })
})

describe('eventMarkers', () => {
  it('marks the window only, oldest first, one per kind a day', () => {
    const markers = eventMarkers(
      [
        { date: '2026-06-01', event: 'Sold', price: 500000, source: null, kind: 'sold' },
        {
          date: '2026-03-01',
          event: 'Listed for sale',
          price: 520000,
          source: null,
          kind: 'listed',
        },
        { date: '2026-03-01', event: 'Listed', price: 520000, source: null, kind: 'listed' },
        { date: '2026-04-01', event: 'Price change', price: 510000, source: null, kind: null },
        { date: '2019-01-01', event: 'Sold', price: 300000, source: null, kind: 'sold' },
      ],
      '2021-12-09'
    )
    expect(markers.map((m) => [m.date, m.kind])).toEqual([
      ['2026-03-01', 'listed'],
      ['2026-06-01', 'sold'],
    ])
  })
})

describe('markerRows', () => {
  it('drops a label to the next row when it would overlap the one before', () => {
    const day = 86_400_000
    const at = (d: string, kind: 'listed' | 'sold' = 'listed') => ({
      t: dayToTime(d),
      date: d,
      kind,
      price: null,
    })
    const rows = markerRows(
      [at('2026-01-01'), at('2026-01-20', 'sold'), at('2026-09-01')],
      60 * day
    )
    expect(rows).toEqual([0, 1, 0])
  })

  it('opens a third row for three close together, then reuses the oldest', () => {
    const day = 86_400_000
    const at = (d: string) => ({ t: dayToTime(d), date: d, kind: 'sold' as const, price: null })
    const rows = markerRows(
      [at('2026-01-01'), at('2026-01-10'), at('2026-01-20'), at('2026-01-25')],
      60 * day
    )
    expect(rows).toEqual([0, 1, 2, 0])
  })
})

describe('sourceRows', () => {
  it('reads each estimator newest point against the blend', () => {
    const rows = sourceRows(
      [
        series('zillow', [
          ['2026-12-01', 500000],
          ['2026-11-01', 480000],
        ]),
        series('cotality', [['2026-12-01', 400000]]),
      ],
      [{ date: '2026-12-01', value: 500000 }]
    )
    expect(rows.map((r) => [r.estimator, r.latest.value, r.vsBlend])).toEqual([
      ['zillow', 500000, 0],
      ['cotality', 400000, -0.2],
    ])
  })

  it('has no comparison without a blend', () => {
    expect(sourceRows([series('zillow', [['2026-12-01', 1]])], [])[0].vsBlend).toBeNull()
  })
})

describe('homeType', () => {
  it.each([
    ['SINGLE_FAMILY', 'Single family'],
    ['single-family', 'Single family'],
    ['Condo', 'Condo'],
  ])('%s reads as %s', (raw, words) => {
    expect(homeType(raw)).toBe(words)
  })
})

describe('netWorthStartNote', () => {
  const money = (n: number) => `$${n.toLocaleString('en-US')}`
  const day = (d: string) => `<${d}>`
  const start = (counted_from: string, estimates_begin: string, paid: number | null = null) => ({
    counted_from,
    estimates_begin,
    paid,
  })

  it('asks for a purchase date when there is none', () => {
    expect(netWorthStartNote(null, null, money, day)).toMatch(/Add the date you bought it/)
  })

  it('says the price paid counts until the estimates begin', () => {
    expect(
      netWorthStartNote('2012-06-01', start('2012-06-01', '2016-03-01', 402000), money, day)
    ).toBe('Estimates begin <2016-03-01>. Until then net worth counts the $402,000 paid.')
  })

  it('says where counting starts when there is no price, and how to start earlier', () => {
    expect(netWorthStartNote('2012-06-01', start('2016-03-01', '2016-03-01'), money, day)).toBe(
      'Estimates begin <2016-03-01>, so net worth counts the house from then. To count it from <2012-06-01>, add what you paid as a value on that date.'
    )
  })

  it('says nothing when the house counts from the day it was bought', () => {
    expect(netWorthStartNote('2020-06-01', start('2020-06-01', '2016-03-01'), money, day)).toBe(
      null
    )
    // A value typed on the purchase day: counted from then, no price needed.
    expect(netWorthStartNote('2012-06-01', start('2012-06-01', '2016-03-01'), money, day)).toBe(
      null
    )
  })

  it('says nothing before the house has been checked', () => {
    expect(netWorthStartNote('2012-06-01', null, money, day)).toBe(null)
  })
})
