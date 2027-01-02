import { describe, expect, it } from 'vitest'
import type { DispensableMonth } from '../../../types'
import { formatMoneyWithOptions } from '../../../utils/money'
import { dispensableReport } from './dispensableReportFixture'
import {
  changeCell,
  changeFrom,
  dispensableMetrics,
  exportRows,
  payeeRows,
  periodBars,
  periods,
  purchaseCategories,
  purchaseRows,
  shareOf,
  toneClass,
} from './dispensableView'

const money = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')
const metrics = (data = dispensableReport()) => dispensableMetrics(data, money, (m) => `<${m}>`)

function month(iso: string, over: Partial<DispensableMonth> = {}): DispensableMonth {
  return {
    month: iso,
    total: 10,
    purchases: 1,
    assigned: 20,
    left: 5,
    over: 0,
    partial: false,
    estimated: false,
    ...over,
  }
}

describe('changeFrom', () => {
  it('is the percentage change against the window before', () => {
    expect(changeFrom(240, 300)).toBe(-20)
  })

  it('is null with no window before, or one that came to nothing', () => {
    expect(changeFrom(240, null)).toBeNull()
    expect(changeFrom(240, undefined)).toBeNull()
    expect(changeFrom(240, 0)).toBeNull()
  })
})

describe('dispensableMetrics', () => {
  it('states spent, assigned with what is available, over, and the average month', () => {
    expect(metrics().map((m) => [m.label, m.value, m.sub, m.warning])).toEqual([
      ['Spent', '$240.00', '4 purchases, 1 refund', false],
      ['Assigned', '$210.00', '$60.00 available at the end of <2026-05-01>', false],
      ['Over by', '$30.00', 'Over in 1 of 2 months', true],
      ['Average month', '$120.00', 'Full months only', false],
    ])
    expect(metrics()[3].delta).toEqual({ value: -20, label: 'vs before', good: 'down' })
  })

  it('reads a range that ends in the running month as available now', () => {
    const data = dispensableReport()
    data.monthly[1].partial = true
    expect(metrics(data)[1].sub).toBe('$60.00 available now')
  })

  it('has no average before a month is over, and does not call zero over', () => {
    const [, , over, average] = metrics(
      dispensableReport({ average_month: null, over: 0, months_over: 0 })
    )
    expect([average.value, average.sub]).toEqual(['—', 'No full month yet'])
    expect([over.value, over.warning]).toEqual(['$0.00', false])
  })

  it('draws no change without a window before', () => {
    expect(metrics(dispensableReport({ previous: null }))[3].delta).toBeNull()
  })
})

describe('changeCell', () => {
  it('is red for a rise, green for a drop, and a dash with nothing to compare', () => {
    expect(changeCell(130, 100)).toEqual({ text: '+30%', tone: 'bad' })
    expect(changeCell(110, 200)).toEqual({ text: '−45%', tone: 'good' })
    expect(changeCell(60, 0)).toEqual({ text: '—', tone: 'neutral' })
    expect(changeCell(60, null)).toEqual({ text: '—', tone: 'neutral' })
    expect(toneClass('bad')).toBe('text-negative')
    expect(toneClass('good')).toBe('text-positive')
  })

  it('has no sign or colour for a change that rounds to nothing', () => {
    expect(changeCell(100.2, 100)).toEqual({ text: '0%', tone: 'neutral' })
  })
})

describe('periods', () => {
  it('lists each month with its own dates, ending where the range does', () => {
    const data = dispensableReport({ end_date: '2026-05-12' })
    expect(periods(data).map((p) => [p.kind, p.start, p.end])).toEqual([
      ['month', '2026-04-01', '2026-04-30'],
      ['month', '2026-05-01', '2026-05-12'],
    ])
  })

  it('stays by month at two years and reads by year past it', () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      month(`${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`)
    )
    const of = (n: number) =>
      periods(dispensableReport({ monthly: many.slice(0, n), end_date: '2026-01-31' }))
    expect(of(24)).toHaveLength(24)
    expect(of(25).map((p) => [p.kind, p.key])).toEqual([
      ['year', '2024'],
      ['year', '2025'],
      ['year', '2026'],
    ])
  })

  it('adds a year up but takes what is available from its last month', () => {
    // Available is a running balance: twelve of them added up is nothing.
    const many = Array.from({ length: 26 }, (_, i) =>
      month(`${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`, {
        left: i,
        over: i === 3 ? 7 : 0,
        partial: i === 25,
      })
    )
    const [first, , last] = periods(dispensableReport({ monthly: many, end_date: '2026-02-09' }))
    expect(first).toMatchObject({
      total: 120,
      assigned: 240,
      purchases: 12,
      left: 11,
      over: 7,
      start: '2024-01-01',
      end: '2024-12-31',
      partial: false,
    })
    expect(last).toMatchObject({ total: 20, left: 25, end: '2026-02-09', partial: true })
  })
})

describe('periodBars', () => {
  const bar = (over: Partial<DispensableMonth>) =>
    periodBars(periods(dispensableReport({ monthly: [month('2026-05-01', over)] })))[0]

  it('splits spending into what the envelopes covered and what they did not', () => {
    expect(bar({ total: 200, over: 30 })).toMatchObject({ within: 170, overPart: 30 })
  })

  it('never draws more red than was spent', () => {
    // An envelope can go short by money moved out of it, which is not spending.
    expect(bar({ total: 20, over: 50 })).toMatchObject({ within: 0, overPart: 20 })
    expect(bar({ total: -15, over: 50 })).toMatchObject({ within: -15, overPart: 0 })
  })
})

describe('purchaseRows', () => {
  const all = { search: '', categoryId: '', order: 'largest' as const }
  const rows = (over: Partial<Parameters<typeof purchaseRows>[1]> = {}) =>
    purchaseRows(dispensableReport().purchases, { ...all, ...over })

  it('runs the share up to the whole list, largest first', () => {
    expect(rows().map((p) => [p.amount, Math.round(p.runningShare)])).toEqual([
      [100, 40],
      [60, 64],
      [50, 84],
      [40, 100],
    ])
  })

  it('orders by date, newest first', () => {
    expect(rows({ order: 'newest' }).map((p) => p.transaction_id)).toEqual([
      't-noodle',
      't-none',
      't-loom',
      't-yarn',
    ])
  })

  it('finds a purchase by payee, memo or category', () => {
    const ids = (search: string) => rows({ search }).map((p) => p.transaction_id)
    expect(ids('noodle')).toEqual(['t-noodle'])
    expect(ids(' LOOM ')).toEqual(['t-loom'])
    expect(ids('takeout')).toEqual(['t-noodle', 't-none'])
    expect(ids('zzz')).toEqual([])
  })

  it('narrows to a category, and the share is of what is listed', () => {
    const found = rows({ categoryId: 'c-hobbies' })
    expect(found.map((p) => p.transaction_id)).toEqual(['t-loom', 't-yarn'])
    expect(found.at(-1)?.runningShare).toBe(100)
  })

  it('leaves the served list in its order', () => {
    const { purchases } = dispensableReport()
    const before = purchases.map((p) => p.transaction_id)
    purchaseRows(purchases, { ...all, order: 'newest' })
    expect(purchases.map((p) => p.transaction_id)).toEqual(before)
  })
})

describe('payeeRows', () => {
  it('orders by how often, then by how much', () => {
    const { payees } = dispensableReport()
    payees[1].purchases = 9
    expect(payeeRows(payees, 'often').map((p) => p.payee_id)).toEqual([
      'p-noodle',
      'p-crafts',
      null,
    ])
    expect(payeeRows(payees, 'spent')).toBe(payees)
  })
})

describe('shareOf', () => {
  it('is a part of the spending, and nothing for a payee that gave back more', () => {
    expect(shareOf(60, 240)).toBe(0.25)
    expect(shareOf(-5, 240)).toBe(0)
    expect(shareOf(5, 0)).toBe(0)
  })
})

describe('purchaseCategories', () => {
  it('offers only categories that have a purchase', () => {
    const data = dispensableReport()
    data.categories[0].purchases = 0
    expect(purchaseCategories(data).map((c) => c.name)).toEqual(['Takeout'])
  })
})

describe('exportRows', () => {
  it('exports what the tab lists', () => {
    const data = dispensableReport()
    expect(exportRows(data, 'overview')[1]).toEqual({
      month: '2026-05-01',
      spent: 200,
      purchases: 3,
      assigned: 100,
      available: 60,
      over: 30,
    })
    expect(exportRows(data, 'purchases').map((r) => r.amount)).toEqual([100, 60, 50, 40])
    expect(exportRows(data, 'payees').map((r) => r.spent)).toEqual([130, 60, 50])
    expect(exportRows(data, 'categories').map((r) => [r.category, r.available])).toEqual([
      ['Hobbies', 90],
      ['Takeout', -30],
    ])
  })
})
