import { describe, expect, it } from 'vitest'
import { makeWish } from '../../test-utils/factories'
import { csvFilename, csvRows, type CsvContext } from './wishlistCsv'

const ctx: CsvContext = {
  tags: [
    { id: 't-home', name: 'Home office', wanted: 1, bought: 0, let_go: 0 },
    { id: 't-music', name: 'Music', wanted: 1, bought: 0, let_go: 0 },
  ],
  ownerName: (id) => (id === 'u-sam' ? 'Sam Rivera' : 'Household'),
}

describe('csvRows', () => {
  it('a wanted row: one per item, its tags joined, amounts as numbers', () => {
    const keyboard = makeWish({
      name: 'Mechanical keyboard',
      vendor: 'Bytewise',
      owner_user_id: 'u-sam',
      price: 175,
      tag_ids: ['t-home', 't-music', 't-gone'],
      is_priority: true,
      wait_reason: 'The old one still works.',
      envelope: { category_id: 'c', name: 'Shopping', available: 80 },
    })
    expect(csvRows([keyboard], 'wanted', ctx)).toEqual([
      {
        Item: 'Mechanical keyboard',
        Vendor: 'Bytewise',
        Whose: 'Sam Rivera',
        Price: 175,
        Quantity: 1,
        Total: 175,
        Tags: 'Home office; Music',
        Added: '2026-11-26',
        Priority: 'Yes',
        'Waiting because': 'The old one still works.',
        'Comes out of': 'Shopping',
        'Cool-off ends': '2026-12-26',
        Link: '',
      },
    ])
  })

  it('a bought row: nothing paid said is a blank, never zero', () => {
    const lamp = makeWish({
      status: 'bought',
      bought_on: '2026-11-20',
      paid: null,
      ending: { on: '2026-11-20', days: 44, vs_cooling: 14, waited_out: true },
    })
    const [row] = csvRows([lamp], 'bought', ctx)
    expect(row).toMatchObject({
      Paid: null,
      Bought: '2026-11-20',
      'Days waited': 44,
      'Days past the cool-off': 14,
    })
    expect(row).not.toHaveProperty('Priority')
  })

  it('a let-go row says when and why', () => {
    const watch = makeWish({
      status: 'let_go',
      let_go_on: '2026-09-03',
      let_go_reason: 'The phone already counts steps.',
      ending: { on: '2026-09-03', days: 9, vs_cooling: -21, waited_out: false },
    })
    expect(csvRows([watch], 'let_go', ctx)[0]).toMatchObject({
      'Let go': '2026-09-03',
      'Days on the list': 9,
      Why: 'The phone already counts steps.',
    })
  })

  it('keeps the order it is given', () => {
    const a = makeWish({ id: 'a', name: 'A' })
    const b = makeWish({ id: 'b', name: 'B' })
    expect(csvRows([b, a], 'wanted', ctx).map((r) => r.Item)).toEqual(['B', 'A'])
  })
})

describe('csvFilename', () => {
  it('names the list it holds', () => {
    expect(csvFilename('wanted')).toMatch(/wishlist-wanted.*\.csv$/)
    expect(csvFilename('let_go')).toMatch(/wishlist-let-go.*\.csv$/)
  })
})
