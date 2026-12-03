import { describe, expect, it } from 'vitest'
import type { Wish, WishlistProject } from '../../../api/wishlist'
import { reachCell, wishRows } from './wishlistTable'

const fmt = {
  formatMoney: (n: number) => `$${n.toFixed(2)}`,
  formatMoneyIn: (n: number, c: string | null) => `${c ?? '$'}${n.toFixed(2)}`,
  formatDate: (s: string) => `<${s}>`,
  settings: { currencyCode: 'USD' },
}

function wish(over: Partial<Wish> = {}): Wish {
  return {
    id: 'w1',
    project_id: null,
    name: 'Standing desk',
    url: null,
    notes: null,
    wait_reason: null,
    cost: 350,
    priority: 0,
    is_priority: false,
    status: 'open',
    funding: {
      mode: 'existing',
      category_id: 'c1',
      category_name: 'Fun Money',
      inherited: false,
      owns_envelope: false,
      target_date: null,
    },
    cooling_until: null,
    cooling: false,
    added_on: '2026-09-15',
    last_affirmed_at: null,
    affirmed_on: null,
    review_due: false,
    done_at: null,
    dropped_at: null,
    created_at: '2026-09-15T10:00:00Z',
    reach: { state: 'months', months: 3, date: '2026-12-01', ahead_cost: 0, progress: 0.25 },
    settlement: null,
    ...over,
  } as Wish
}

describe('reachCell', () => {
  it('says Now when the money is there', () => {
    const now = wish({ reach: { ...wish().reach!, state: 'now', months: 0, date: null } })
    expect(reachCell(now, fmt)).toBe('Now')
  })

  it('gives the date it comes within reach', () => {
    expect(reachCell(wish(), fmt)).toBe('<2026-12-01>')
  })

  it('counts months when there is no date to give', () => {
    const one = wish({ reach: { ...wish().reach!, months: 1, date: null } })
    const five = wish({ reach: { ...wish().reach!, months: 5, date: null } })
    expect(reachCell(one, fmt)).toBe('1 month')
    expect(reachCell(five, fmt)).toBe('5 months')
  })

  it('says there is no pace when nothing is being set aside', () => {
    const idle = wish({ reach: { ...wish().reach!, state: 'no_rate', months: null, date: null } })
    expect(reachCell(idle, fmt)).toBe('No pace')
  })

  it('says there is no envelope, however it comes to have none', () => {
    const unlinked = wish({ reach: { ...wish().reach!, state: 'unlinked' } })
    const none = wish({ funding: { ...wish().funding, mode: 'none', category_name: null } })
    expect(reachCell(unlinked, fmt)).toBe('No envelope')
    expect(reachCell(none, fmt)).toBe('No envelope')
    expect(reachCell(wish({ reach: null }), fmt)).toBe('No envelope')
  })
})

describe('wishRows', () => {
  const projects = [{ id: 'p1', name: 'Home office' }] as WishlistProject[]

  it('is one row per wish, in the order given', () => {
    const rows = wishRows([wish({ id: 'a', name: 'A' }), wish({ id: 'b', name: 'B' })], [], fmt)
    expect(rows.map((r) => r.name)).toEqual(['A', 'B'])
  })

  it('shows the served figures, formatted', () => {
    const [row] = wishRows([wish()], projects, fmt)
    expect(row).toMatchObject({
      cost: '$350.00',
      reach: '<2026-12-01>',
      reachNow: false,
      envelope: 'Fun Money',
      added: '<2026-09-15>',
    })
  })

  it('marks a pinned wish instead of floating it', () => {
    expect(wishRows([wish({ is_priority: true })], [], fmt)[0].pinned).toBe(true)
  })

  it('names the project a wish belongs to', () => {
    expect(wishRows([wish({ project_id: 'p1' })], projects, fmt)[0].project).toBe('Home office')
    expect(wishRows([wish({ project_id: 'gone' })], projects, fmt)[0].project).toBeNull()
  })

  it("says when the envelope is the project's", () => {
    const inherited = wish({ funding: { ...wish().funding, inherited: true } })
    expect(wishRows([inherited], [], fmt)[0].envelope).toBe('Fun Money (project)')
  })

  it('has a dash where there is no envelope', () => {
    const none = wish({ funding: { ...wish().funding, mode: 'none', category_name: null } })
    expect(wishRows([none], [], fmt)[0].envelope).toBe('—')
  })

  it('shows a cooling-off only while it is still running', () => {
    const cooling = wish({ cooling: true, cooling_until: '2026-09-29' })
    const cooled = wish({ cooling: false, cooling_until: '2026-09-01' })
    expect(wishRows([cooling], [], fmt)[0].coolingUntil).toBe('<2026-09-29>')
    expect(wishRows([cooled], [], fmt)[0].coolingUntil).toBeNull()
  })

  it('carries why it is being waited on', () => {
    const [row] = wishRows([wish({ wait_reason: 'After the move.' })], [], fmt)
    expect(row.why).toBe('After the move.')
    expect(wishRows([wish()], [], fmt)[0].why).toBeNull()
  })

  it('flags within reach only when there is an envelope to reach it from', () => {
    const now = { ...wish().reach!, state: 'now' as const }
    expect(wishRows([wish({ reach: now })], [], fmt)[0].reachNow).toBe(true)
    const noEnvelope = wish({ reach: now, funding: { ...wish().funding, mode: 'none' } })
    expect(wishRows([noEnvelope], [], fmt)[0].reachNow).toBe(false)
  })
})

describe('the price its page stated', () => {
  const seen = (price: number, currency: string | null = 'USD') => ({
    snapshot_id: 's1',
    price,
    currency,
    seen_at: '2027-01-10T12:00:00',
    seen_on: null,
    source: 'check',
    note: null,
    user_id: null,
    has_screenshot: false,
    earlier: null,
    readings: 1,
  })

  it('is blank until a reading stated one', () => {
    expect(wishRows([wish()], [], fmt)[0].priceSeen).toBeNull()
  })

  it('gives the price and the day, and says when it is below the cost', () => {
    const [row] = wishRows([wish({ price_seen: seen(329) })], [], fmt)
    expect(row.priceSeen).toEqual({ price: 'USD329.00', on: '<2027-01-10>', below: true })
    expect(wishRows([wish({ price_seen: seen(399) })], [], fmt)[0].priceSeen?.below).toBe(false)
  })
})
