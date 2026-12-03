import { describe, expect, it } from 'vitest'
import type { PageReading } from '../../../api/wishlist'
import { canRemove, checkHandPrice, pricePoints, readingFrom } from './wishDetails'

/** The served `max_price_note`. */
const NOTE_MAX = 120
import { WISH_COLUMNS, offeredColumns, shownColumns, toggleColumn } from './wishlistTable'

function reading(over: Partial<PageReading>): PageReading {
  return {
    id: 'r',
    url: 'https://shop.example.com/desks/oak',
    final_url: 'https://shop.example.com/desks/oak',
    title: null,
    price: 349,
    currency: 'USD',
    via: 'browser',
    source: 'check',
    has_screenshot: false,
    seen_at: '2026-12-02T12:00:00Z',
    seen_on: null,
    note: null,
    user_name: null,
    ...over,
  }
}

const hand = (over: Partial<PageReading> = {}) =>
  reading({
    source: 'hand',
    url: null,
    final_url: null,
    via: null,
    user_name: 'Jane',
    seen_on: '2026-11-09',
    ...over,
  })

describe('pricePoints', () => {
  it('charts the priced readings oldest first, marking the ones entered by hand', () => {
    const points = pricePoints(
      [
        reading({ id: 'new', price: 379, seen_at: '2026-12-02T12:00:00Z' }),
        reading({ id: 'none', price: null, seen_at: '2026-11-25T12:00:00Z' }),
        hand({ id: 'hand', price: 399, seen_at: '2026-11-09T12:00:00Z' }),
      ],
      'USD'
    )
    expect(points.map((p) => [p.id, p.price, p.hand])).toEqual([
      ['hand', 399, true],
      ['new', 379, false],
    ])
  })

  it('puts a hand-entered price on the day chosen', () => {
    const [point] = pricePoints(
      [hand({ seen_on: '2026-12-01', seen_at: '2026-12-02T07:59:59Z' })],
      'USD'
    )
    expect(point.day).toBe('2026-12-01')
  })

  it('leaves out a price in another currency, which one axis cannot hold', () => {
    const points = pricePoints([reading({ currency: 'EUR' }), reading({ id: 'b' })], 'USD')
    expect(points.map((p) => p.id)).toEqual(['b'])
  })
})

describe('readingFrom', () => {
  it('names the page and how it was loaded', () => {
    expect(readingFrom(reading({ via: 'flaresolverr' }))).toBe('Page · FlareSolverr')
  })

  it('names who entered a price, and where they saw it', () => {
    expect(readingFrom(hand({ note: 'In store' }))).toBe('Entered by Jane · In store')
    expect(readingFrom(hand())).toBe('Entered by Jane')
    expect(readingFrom(hand({ user_name: null }))).toBe('Entered by someone')
  })
})

describe('canRemove', () => {
  it('only a price someone entered, never a page reading', () => {
    expect(canRemove(hand())).toBe(true)
    expect(canRemove(reading({}))).toBe(false)
    expect(canRemove(reading({ source: 'chat' }))).toBe(false)
  })
})

describe('checkHandPrice', () => {
  const today = '2026-12-03'

  it('sends a typed price, the day and the trimmed note', () => {
    expect(
      checkHandPrice({ price: '$1,299.50', day: '2026-12-01', note: ' In store ' }, today, NOTE_MAX)
    ).toEqual({ ok: true, body: { price: 1299.5, seen_on: '2026-12-01', note: 'In store' } })
    expect(checkHandPrice({ price: '20', day: today, note: '  ' }, today, NOTE_MAX)).toEqual({
      ok: true,
      body: { price: 20, seen_on: today, note: null },
    })
  })

  it.each([
    ['', 'Enter a price above zero'],
    ['0', 'Enter a price above zero'],
    ['-5', 'Enter a price above zero'],
    ['abc', 'Enter a price above zero'],
  ])('refuses %j', (price, error) => {
    expect(checkHandPrice({ price, day: today, note: '' }, today, NOTE_MAX)).toEqual({
      ok: false,
      error,
    })
  })

  it('measures the note once trimmed, as the server does', () => {
    const at = checkHandPrice(
      { price: '5', day: today, note: ` ${'x'.repeat(NOTE_MAX)} ` },
      today,
      NOTE_MAX
    )
    expect(at.ok).toBe(true)
    const over = checkHandPrice(
      { price: '5', day: today, note: 'x'.repeat(NOTE_MAX + 1) },
      today,
      NOTE_MAX
    )
    expect(over).toEqual({
      ok: false,
      error: `Where it was seen can be at most ${NOTE_MAX} characters`,
    })
  })

  it('refuses a day still to come, and no day at all', () => {
    expect(checkHandPrice({ price: '5', day: '2026-12-04', note: '' }, today, NOTE_MAX).ok).toBe(
      false
    )
    expect(checkHandPrice({ price: '5', day: '', note: '' }, today, NOTE_MAX).ok).toBe(false)
  })
})

describe('the table columns', () => {
  it('shows five by default, in the table order', () => {
    expect(shownColumns(null, true).map((c) => c.id)).toEqual([
      'cost',
      'priceSeen',
      'reach',
      'envelope',
    ])
  })

  it('offers Owner only where there are owners, even when asked for', () => {
    expect(offeredColumns(false).map((c) => c.id)).not.toContain('owner')
    expect(shownColumns(['owner', 'cost'], false).map((c) => c.id)).toEqual(['cost'])
    expect(shownColumns(['cost', 'owner'], true).map((c) => c.id)).toEqual(['owner', 'cost'])
  })

  it('passes over a saved column that no longer exists', () => {
    expect(shownColumns(['gone', 'why'], false).map((c) => c.id)).toEqual(['why'])
  })

  it('starts a first change from the defaults, so unticking one keeps the rest', () => {
    expect(toggleColumn(null, 'cost')).toEqual(['priceSeen', 'reach', 'envelope'])
    expect(toggleColumn(null, 'why')).toEqual(['cost', 'priceSeen', 'reach', 'envelope', 'why'])
    expect(toggleColumn(['why'], 'why')).toEqual([])
  })

  it('names each column once', () => {
    const ids = WISH_COLUMNS.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
