import { describe, expect, it } from 'vitest'
import { formatMoneyWithOptions, PRIVACY_MASK } from '../../../utils/money'
import { dispensableReport } from './dispensableReportFixture'
import {
  categoryRows,
  changeFrom,
  dispensableMetrics,
  exportRows,
  monthBars,
  toneClass,
} from './dispensableView'

const money = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

describe('changeFrom', () => {
  it('is the percentage change against the window before', () => {
    expect(changeFrom(240, 300)).toBe(-20)
    expect(changeFrom(12, 10)).toBe(20)
  })

  it('is null with no window before, never 0', () => {
    expect(changeFrom(240, null)).toBeNull()
    expect(changeFrom(240, undefined)).toBeNull()
  })

  it('is null when the window before came to nothing — not +∞%', () => {
    expect(changeFrom(240, 0)).toBeNull()
  })
})

describe('dispensableMetrics', () => {
  it('pairs each figure with its change, lower always the good direction', () => {
    const cards = dispensableMetrics(dispensableReport(), money, money)
    expect(cards.map((c) => c.label)).toEqual(['Spent', 'Purchases', 'Under $20.00', 'Over a year'])
    expect(cards[0]).toEqual({
      label: 'Spent',
      value: '$240.00',
      sub: '$300.00 the window before',
      delta: { value: -20, label: 'vs before', good: 'down' },
    })
    expect(cards[2]).toMatchObject({
      value: '12',
      sub: '$96.00 in small purchases',
      delta: { value: 20, good: 'down' },
    })
  })

  it('labels the small card with the unmasked rule and masks its figures', () => {
    const masked = () => `€${PRIVACY_MASK}`
    const rule = (n: number) => formatMoneyWithOptions(n, 'EUR', 'dot_comma')
    expect(dispensableMetrics(dispensableReport(), masked, rule)[2]).toMatchObject({
      label: 'Under €20,00',
      sub: `€${PRIVACY_MASK} in small purchases`,
    })
  })

  it('moves the yearly pace by the total’s change: the windows are equal in length', () => {
    const [spent, , , pace] = dispensableMetrics(dispensableReport(), money, money)
    expect(pace.value).toBe('$2,825.81')
    expect(pace.delta).toEqual(spent.delta)
  })

  it('prints a purchase count of zero as itself, with no average', () => {
    const data = dispensableReport({
      current: { total: 0, purchases: 0, average_purchase: null, small_count: 0, small_total: 0 },
    })
    expect(dispensableMetrics(data, money, money)[1]).toMatchObject({
      value: '0',
      sub: 'None in this range',
    })
  })

  it('draws no change at all without a window before', () => {
    const data = dispensableReport({ previous: null, previous_start: null, previous_end: null })
    const cards = dispensableMetrics(data, money, money)
    expect(cards.map((c) => c.delta)).toEqual([null, null, null, null])
    expect(cards[0].sub).toBe('No window before to compare')
  })

  it('draws no change from a window before that spent nothing', () => {
    const zero = { total: 0, purchases: 0, average_purchase: null, small_count: 0, small_total: 0 }
    const cards = dispensableMetrics(dispensableReport({ previous: zero }), money, money)
    expect(cards.map((c) => c.delta)).toEqual([null, null, null, null])
    expect(cards[0].sub).toBe('$0.00 the window before')
  })
})

describe('categoryRows', () => {
  it('gives each category its change in money, red for a rise and green for a drop', () => {
    const rows = categoryRows(dispensableReport(), money)
    expect(rows.map((r) => [r.name, r.change, r.tone])).toEqual([
      ['Coffee', '+$40.00', 'bad'],
      ['Takeout', '−$100.00', 'good'],
    ])
    expect(toneClass('bad')).toBe('text-negative')
    expect(toneClass('good')).toBe('text-positive')
  })

  it('leaves the change blank, not +$0.00, without a window before', () => {
    const data = dispensableReport()
    data.categories = data.categories.map((c) => ({ ...c, previous_total: null }))
    expect(categoryRows(data, money).map((r) => [r.change, r.tone])).toEqual([
      [null, 'neutral'],
      [null, 'neutral'],
    ])
  })

  it('reads an unchanged category as neutral, without a sign', () => {
    const data = dispensableReport()
    data.categories = [{ ...data.categories[0], total: 100, previous_total: 100 }]
    expect(categoryRows(data, money)[0]).toMatchObject({ change: '$0.00', tone: 'neutral' })
  })
})

describe('monthBars', () => {
  it('marks the months the range covers', () => {
    expect(monthBars(dispensableReport()).map((b) => [b.month, b.inRange])).toEqual([
      ['2026-04-01', false],
      ['2026-05-01', true],
      ['2026-06-01', false],
    ])
  })

  it('marks a month the range only touches', () => {
    const data = dispensableReport({ start_date: '2026-04-20', end_date: '2026-05-10' })
    expect(monthBars(data).map((b) => b.inRange)).toEqual([true, true, false])
  })
})

describe('exportRows', () => {
  it('lists each category, then each repeat payee', () => {
    const rows = exportRows(dispensableReport())
    expect(rows.map((r) => [r.kind, r.name, r.total])).toEqual([
      ['category', 'Coffee', 140],
      ['category', 'Takeout', 100],
      ['repeat payee', 'Corner Cafe', 54],
      ['repeat payee', 'Station Kiosk', 21],
    ])
  })
})
