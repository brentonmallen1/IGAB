import { describe, expect, it } from 'vitest'
import { dayToTime } from '../../../utils/dates'
import {
  BAND_KEY,
  BEST_KEY,
  LOW_KEY,
  RECORDED_KEY,
  carChartRows,
  carName,
  latestRange,
  rangeHeadline,
} from './vehicleView'

const money = (n: number) => `$${n.toLocaleString('en-US')}`

describe('carName', () => {
  it('reads year, make and model as written', () => {
    expect(carName({ year: 2019, make: 'Toyota', model: 'Camry' })).toBe('2019 Toyota Camry')
  })
})

describe('latestRange', () => {
  it('is nothing before the first check', () => {
    expect(latestRange([])).toBeNull()
  })

  it('is the newest day, whatever order the days come in', () => {
    const r = latestRange([
      { date: '2026-12-10', low: 19800, high: 21400 },
      { date: '2026-11-10', low: 20100, high: 21900 },
    ])
    expect(r?.date).toBe('2026-12-10')
  })
})

describe('rangeHeadline', () => {
  it('leads with the best case and gives the range it tops', () => {
    expect(rangeHeadline({ date: '2026-12-10', low: 19800, high: 21400 }, money)).toBe(
      'Best case $21,400 · range $19,800–$21,400'
    )
  })

  it('is one figure when only one landed, or both agreed', () => {
    expect(rangeHeadline({ date: '2026-12-10', low: 21400, high: 21400 }, money)).toBe(
      'Best case $21,400'
    )
  })
})

describe('carChartRows', () => {
  it('puts the band, the best case and the register on one axis, oldest first', () => {
    const rows = carChartRows(
      [
        { date: '2026-12-10', low: 19800, high: 21400 },
        { date: '2026-11-10', low: 20100, high: 21900 },
      ],
      [
        { date: '2026-11-10', value: 21900 },
        { date: '2026-11-20', value: 21000 },
      ]
    )
    expect(rows).toEqual([
      {
        t: dayToTime('2026-11-10'),
        [BAND_KEY]: [20100, 21900],
        [BEST_KEY]: 21900,
        [LOW_KEY]: 20100,
        [RECORDED_KEY]: 21900,
      },
      // A value typed on a day nobody read: no band that day.
      { t: dayToTime('2026-11-20'), [RECORDED_KEY]: 21000 },
      {
        t: dayToTime('2026-12-10'),
        [BAND_KEY]: [19800, 21400],
        [BEST_KEY]: 21400,
        [LOW_KEY]: 19800,
      },
    ])
  })
})
