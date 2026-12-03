import { describe, expect, it } from 'vitest'
import type { PriceSeen } from '../../../api/wishlist'
import { belowCost, changeText, priceText, readingDay, seenDay } from './priceSeenCopy'

const fmt = {
  formatMoneyIn: (n: number, c: string | null) => `${c ?? 'USD'} ${n.toFixed(2)}`,
  formatDate: (d: string) => d,
}

function seen(price: number, earlier: number | null, currency: string | null = 'USD'): PriceSeen {
  const point = (p: number, day: string) => ({
    snapshot_id: day,
    price: p,
    currency,
    seen_at: `${day}T12:00:00`,
    seen_on: null,
    source: 'check',
    note: null,
    user_id: null,
    has_screenshot: false,
  })
  return {
    ...point(price, '2027-01-10'),
    earlier: earlier === null ? null : point(earlier, '2026-12-02'),
    readings: 3,
  }
}

describe('priceSeenCopy', () => {
  it('reads an instant as the viewer’s own day', () => {
    expect(seenDay('2027-01-10T12:00:00')).toBe('2027-01-10')
  })

  // A hand price's instant is only where it sorts: the end of its day in the
  // person's zone is already the next day in UTC, and was shown as that.
  it('shows a hand-entered price on the day chosen, not its sort instant', () => {
    expect(readingDay({ seen_at: '2026-12-02T07:59:59Z', seen_on: '2026-12-01' })).toBe(
      '2026-12-01'
    )
    expect(readingDay({ seen_at: '2027-01-10T12:00:00', seen_on: null })).toBe('2027-01-10')
  })

  it('says the price and the day it was seen, in the page’s currency', () => {
    expect(priceText(seen(349, null, 'GBP'), fmt)).toEqual({
      price: 'GBP 349.00',
      on: '2027-01-10',
    })
  })

  it('says which way it moved, or nothing while it has not', () => {
    expect(changeText(seen(349, 380), fmt)).toBe('Down from USD 380.00 on 2026-12-02')
    expect(changeText(seen(399, 380), fmt)).toBe('Up from USD 380.00 on 2026-12-02')
    expect(changeText(seen(349, null), fmt)).toBeNull()
  })

  it('calls a move between two currencies a change, not a direction', () => {
    const moved = seen(300, 380)
    moved.currency = 'GBP'
    expect(changeText(moved, fmt)).toBe('Changed from USD 380.00 on 2026-12-02')
  })

  it('compares with the cost only in the budget’s own currency', () => {
    expect(belowCost(seen(349, null), 380, 'USD')).toBe(true)
    expect(belowCost(seen(349, null, null), 380, 'USD')).toBe(true)
    expect(belowCost(seen(399, null), 380, 'USD')).toBe(false)
    expect(belowCost(seen(10, null, 'GBP'), 380, 'USD')).toBe(false)
  })
})
