import { describe, expect, it } from 'vitest'
import { makeWish } from '../../test-utils/factories'
import { EVERYONE, HOUSEHOLD } from './wishOwner'
import {
  filterWishes,
  groupWishes,
  matchesSearch,
  newestOnTop,
  phoneList,
  priorityFirst,
  recentlyEnded,
  segmentCounts,
  sparklinePoints,
  sumPrices,
  type GroupContext,
} from './wishlistView'

const JANE = 'u-jane'
const SAM = 'u-sam'
const ctx: GroupContext = {
  tags: [
    { id: 't-out', name: 'Outdoors', wanted: 2, bought: 0, let_go: 0 },
    { id: 't-home', name: 'Home office', wanted: 2, bought: 0, let_go: 0 },
    { id: 't-music', name: 'Music', wanted: 1, bought: 0, let_go: 0 },
  ],
  ownerName: (id) => (id === JANE ? 'Jane Doe' : id === SAM ? 'Sam Rivera' : 'Household'),
}

const tent = makeWish({
  id: 'tent',
  name: 'Ultralight tent',
  price: 389,
  is_priority: true,
  tag_ids: ['t-out'],
  added_on: '2026-11-20',
  envelope: { category_id: 'c-ent', name: 'Entertainment', available: 300 },
})
const poles = makeWish({
  id: 'poles',
  name: 'Trekking poles',
  price: 119,
  owner_user_id: JANE,
  tag_ids: ['t-out'],
  added_on: '2026-11-01',
  wait_reason: 'Borrowing a pair for the first trip.',
})
const keyboard = makeWish({
  id: 'keyboard',
  name: 'Mechanical keyboard',
  vendor: 'Bytewise',
  price: 175,
  owner_user_id: SAM,
  tag_ids: ['t-home', 't-music'],
  added_on: '2026-11-25',
  notes: 'Brown switches',
})
const knife = makeWish({
  id: 'knife',
  name: "Chef's knife",
  vendor: 'Copperpot Kitchen',
  price: 160,
  added_on: '2026-12-04',
})

describe('segmentCounts', () => {
  it('counts each list, zeros included', () => {
    const bought = makeWish({ id: 'b', status: 'bought' })
    expect(segmentCounts([tent, poles, bought])).toEqual({ wanted: 2, bought: 1, let_go: 0 })
  })
})

describe('matchesSearch', () => {
  it('looks through the name, vendor, notes, why waiting and why let go', () => {
    const gone = makeWish({ let_go_reason: 'The phone already counts steps.' })
    expect(matchesSearch(tent, 'TENT')).toBe(true)
    expect(matchesSearch(knife, 'copperpot')).toBe(true)
    expect(matchesSearch(keyboard, 'brown')).toBe(true)
    expect(matchesSearch(poles, 'borrowing')).toBe(true)
    expect(matchesSearch(gone, 'counts steps')).toBe(true)
  })

  it('an empty or blank search matches everything; a miss matches nothing', () => {
    expect(matchesSearch(tent, '   ')).toBe(true)
    expect(matchesSearch(tent, 'guitar')).toBe(false)
  })

  it('the envelope it names is not searched: that is what Group by is for', () => {
    expect(matchesSearch(tent, 'Entertainment')).toBe(false)
  })
})

describe('filterWishes', () => {
  const all = [tent, poles, keyboard, knife]
  const none = { query: '', whose: EVERYONE, priorityOnly: false }

  it('narrows to one person, or to the household', () => {
    expect(filterWishes(all, { ...none, whose: JANE }).map((w) => w.id)).toEqual(['poles'])
    expect(filterWishes(all, { ...none, whose: HOUSEHOLD }).map((w) => w.id)).toEqual([
      'tent',
      'knife',
    ])
  })

  it('priority only keeps the priorities', () => {
    expect(filterWishes(all, { ...none, priorityOnly: true }).map((w) => w.id)).toEqual(['tent'])
  })

  it('the search and the filters apply together', () => {
    expect(filterWishes(all, { ...none, query: 'poles', whose: SAM })).toEqual([])
  })
})

describe('ordering', () => {
  it('priorities first, then newest first, the name breaking a tie', () => {
    const twin = makeWish({ id: 'twin', name: 'Aardvark', added_on: knife.added_on })
    expect(priorityFirst([poles, knife, tent, twin]).map((w) => w.id)).toEqual([
      'tent',
      'twin',
      'knife',
      'poles',
    ])
  })

  it('newest on top ignores priority', () => {
    expect(newestOnTop([tent, knife, poles]).map((w) => w.id)).toEqual(['knife', 'tent', 'poles'])
  })

  it('ended items sort by the day they ended, most recent first', () => {
    const early = makeWish({ id: 'early', status: 'bought', bought_on: '2026-03-01' })
    const late = makeWish({ id: 'late', status: 'let_go', let_go_on: '2026-10-20' })
    expect(recentlyEnded([early, late]).map((w) => w.id)).toEqual(['late', 'early'])
  })
})

describe('groupWishes', () => {
  it('an item with two tags is listed under each, and counts in each total', () => {
    const groups = groupWishes([keyboard, tent], 'tag', ctx)
    expect(groups.map((g) => [g.name, g.items.map((w) => w.id), g.total])).toEqual([
      ['Home office', ['keyboard'], 175],
      ['Music', ['keyboard'], 175],
      ['Outdoors', ['tent'], 389],
    ])
  })

  it('"No tag" comes last, after the alphabetical groups', () => {
    const groups = groupWishes([knife, tent, keyboard], 'tag', ctx)
    expect(groups.map((g) => g.name)).toEqual(['Home office', 'Music', 'Outdoors', 'No tag'])
  })

  it('a tag the list no longer has is not a group of its own', () => {
    const stale = makeWish({ id: 'stale', tag_ids: ['t-gone'] })
    expect(groupWishes([stale], 'tag', ctx).map((g) => g.name)).toEqual(['No tag'])
  })

  it('keeps the order it is given within a group (priorities first)', () => {
    const groups = groupWishes(priorityFirst([poles, tent]), 'tag', ctx)
    expect(groups[0].items.map((w) => w.id)).toEqual(['tent', 'poles'])
  })

  it('by vendor folds case, and "No vendor" comes last', () => {
    const lower = makeWish({ id: 'lower', vendor: 'trailhead outfitters ', price: 20 })
    const noVendor = makeWish({ id: 'nv', vendor: null })
    const groups = groupWishes([poles, noVendor, lower, keyboard], 'vendor', ctx)
    expect(groups.map((g) => [g.name, g.items.length])).toEqual([
      ['Bytewise', 1],
      ['Trailhead Outfitters', 2],
      ['No vendor', 1],
    ])
  })

  it('by envelope, with "No envelope" last', () => {
    const groups = groupWishes([poles, tent], 'envelope', ctx)
    expect(groups.map((g) => g.name)).toEqual(['Entertainment', 'No envelope'])
  })

  it('by whose, people alphabetically and the household last', () => {
    const groups = groupWishes([tent, keyboard, poles], 'whose', ctx)
    expect(groups.map((g) => g.name)).toEqual(['Jane Doe', 'Sam Rivera', 'Household'])
  })

  it('none is one untitled group, or no group for an empty list', () => {
    const [only] = groupWishes([tent, poles], 'none', ctx)
    expect(only.name).toBe('')
    expect(only.total).toBe(508)
    expect(groupWishes([], 'none', ctx)).toEqual([])
  })
})

describe('sumPrices', () => {
  it('adds in cents, so a column of prices never drifts', () => {
    const a = makeWish({ price: 0.1 })
    const b = makeWish({ price: 0.2 })
    expect(sumPrices([a, b])).toBe(0.3)
    expect(sumPrices([])).toBe(0)
  })
})

describe('phoneList', () => {
  const all = [poles, keyboard, tent, knife]

  it('Priority narrows to the priorities', () => {
    const [only] = phoneList(all, 'priority', ctx)
    expect(only.items.map((w) => w.id)).toEqual(['tent'])
  })

  it('By tag and By vendor group, priorities first', () => {
    expect(phoneList(all, 'tag', ctx).map((g) => g.name)).toEqual([
      'Home office',
      'Music',
      'Outdoors',
      'No tag',
    ])
    expect(phoneList(all, 'vendor', ctx).at(-1)?.name).toBe('Trailhead Outfitters')
  })

  it('Newest is one list, newest first', () => {
    const [only] = phoneList(all, 'newest', ctx)
    expect(only.items.map((w) => w.id)).toEqual(['knife', 'keyboard', 'tent', 'poles'])
  })
})

describe('sparklinePoints', () => {
  const reading = (seen_at: string, price: number | null, currency: string | null = 'USD') => ({
    id: seen_at,
    url: null,
    final_url: null,
    title: null,
    price,
    currency,
    via: null,
    source: 'check',
    has_screenshot: false,
    seen_at,
    seen_on: null,
    note: null,
    user_name: null,
  })

  it('puts the priced readings in the order they were taken', () => {
    const points = sparklinePoints([
      reading('2026-11-20T09:00:00Z', 109),
      reading('2026-11-01T09:00:00Z', 129),
      reading('2026-11-10T09:00:00Z', null),
    ])
    expect(points.map((p) => p.price)).toEqual([129, 109])
  })

  it('keeps only the latest reading’s currency on the line', () => {
    const points = sparklinePoints([
      reading('2026-11-01T09:00:00Z', 99, 'EUR'),
      reading('2026-11-10T09:00:00Z', 129),
      reading('2026-11-20T09:00:00Z', 119),
    ])
    expect(points.map((p) => p.price)).toEqual([129, 119])
  })
})
