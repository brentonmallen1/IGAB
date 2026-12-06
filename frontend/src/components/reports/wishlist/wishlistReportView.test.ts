import { describe, expect, it } from 'vitest'
import { makeWishlistFigures } from '../../../test-utils/factories'
import {
  chartPoints,
  coolOffWords,
  emptyLine,
  exportRows,
  isEmptyReport,
  letGoWhen,
  monthItemLines,
  outcomeRows,
  reportMetrics,
  whoseShares,
} from './wishlistReportView'

const money = (n: number) => `$${n.toFixed(2)}`
const owner = (id: string | null) =>
  id === null ? 'Household' : id === 'u-jane' ? 'Jane Doe' : '?'

describe('reportMetrics', () => {
  it('words a fresh wishlist without inventing figures', () => {
    const cards = reportMetrics({ figures: makeWishlistFigures(), cooling_days: 30 }, money)
    expect(cards.map((c) => [c.label, c.value, c.sub])).toEqual([
      ['Not spent', '$0.00', 'nothing let go yet'],
      ['Bought only after the cool-off', 'None', 'nothing bought yet'],
      ['Still waiting', '0 things', 'nothing on the list'],
      ['Days from adding to buying', '—', 'nothing bought · cool-off 30'],
    ])
  })

  it('says "its" for one item past its cool-off and "their" for more', () => {
    const one = makeWishlistFigures({
      waiting: { count: 1, total: 80, cooling: 0, past_cooling: 1 },
    })
    const two = makeWishlistFigures({
      waiting: { count: 3, total: 80, cooling: 1, past_cooling: 2 },
    })
    expect(reportMetrics({ figures: one, cooling_days: 7 }, money)[2].sub).toBe(
      '$80.00 · 1 past its cool-off'
    )
    expect(reportMetrics({ figures: two, cooling_days: 7 }, money)[2].sub).toBe(
      '$80.00 · 2 past their cool-off'
    )
  })
})

describe('isEmptyReport', () => {
  it('is empty only with nothing bought, let go or waiting', () => {
    expect(isEmptyReport({ figures: makeWishlistFigures() })).toBe(true)
    expect(
      isEmptyReport({
        figures: makeWishlistFigures({
          waiting: { count: 1, total: 5, cooling: 1, past_cooling: 0 },
        }),
      })
    ).toBe(false)
    expect(isEmptyReport({ figures: makeWishlistFigures({ let_go_count: 1 }) })).toBe(false)
  })
})

describe('chart points and the tooltip', () => {
  const points = chartPoints(
    [
      {
        month: '2026-09-01',
        amount: 229,
        cumulative: 229,
        let_go: [{ name: 'Fitness watch', price: 229 }],
      },
      { month: '2026-10-01', amount: 0, cumulative: 229, let_go: [] },
    ],
    money
  )

  it('carries the served running total, never a client sum', () => {
    expect(points.map((p) => p.total)).toEqual([229, 229])
  })

  it('lists each item let go that month, a line each', () => {
    expect(monthItemLines(points[0])).toEqual(['Fitness watch $229.00'])
    expect(monthItemLines(points[1])).toEqual(['Nothing let go this month'])
  })
})

describe('words', () => {
  it('says when an item was let go', () => {
    expect(letGoWhen(true)).toBe('after waiting it out')
    expect(letGoWhen(false)).toBe('during the cool-off')
  })

  it('says the cool-off, or that there is none', () => {
    expect(coolOffWords(30)).toBe('a 30-day cool-off')
    expect(coolOffWords(0)).toBe('no cool-off')
  })

  it('says which window is empty', () => {
    expect(emptyLine('year')).toMatch(/this year/)
    expect(emptyLine('all')).toMatch(/Nothing on the wishlist yet/)
  })
})

describe('whoseShares', () => {
  it('measures each bar against the largest, household included', () => {
    const rows = whoseShares(
      [
        { owner_user_id: null, total: 400, count: 2 },
        { owner_user_id: 'u-jane', total: 100, count: 1 },
      ],
      owner
    )
    expect(rows).toEqual([
      { key: 'household', name: 'Household', total: 400, share: 1 },
      { key: 'u-jane', name: 'Jane Doe', total: 100, share: 0.25 },
    ])
  })

  it('draws empty bars rather than dividing by zero', () => {
    expect(whoseShares([{ owner_user_id: null, total: 0, count: 0 }], owner)[0].share).toBe(0)
  })
})

describe('outcomeRows', () => {
  it('lists every ending in the board order, absent ones as zero', () => {
    const rows = outcomeRows([
      { key: 'still_wanted', count: 2 },
      { key: 'let_go_during_cooling', count: 3 },
    ])
    expect(rows.map((r) => [r.label, r.count])).toEqual([
      ['Let go during the cool-off', 3],
      ['Waited it out, then let go', 0],
      ['Waited it out, then bought', 0],
      ['Bought before the cool-off ended', 0],
      ['Still in the cool-off', 0],
      ['Past the cool-off, still waiting', 2],
    ])
  })
})

describe('exportRows', () => {
  it('writes amounts as numbers and a missing reason as blank', () => {
    expect(
      exportRows(
        {
          let_go: [
            {
              item_id: 'i1',
              name: 'Throw blanket',
              owner_user_id: 'u-jane',
              let_go_on: '2026-03-02',
              price: 64,
              reason: null,
              waited_out: false,
            },
          ],
        },
        owner
      )
    ).toEqual([
      {
        item: 'Throw blanket',
        whose: 'Jane Doe',
        let_go_on: '2026-03-02',
        when: 'during the cool-off',
        not_spent: 64,
        why: '',
      },
    ])
  })
})
