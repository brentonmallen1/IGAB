import { describe, expect, it } from 'vitest'
import type { PriceSeen } from '../../api/wishlist'
import { makeWish, makeWishlistFigures } from '../../test-utils/factories'
import {
  boughtOutcome,
  boughtSubtitle,
  letGoOutcome,
  letGoSubtitle,
  linkText,
  priceSeenLine,
  similarLine,
  tagCounts,
  waitHelp,
  waitFacts,
  watchSummary,
} from './wishCopy'

/** The words of the item, bought and let-go dialogs, from served facts. */

const money = (n: number) => `$${n.toLocaleString('en-US')}`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayMonth = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number)
  return `${MONTHS[m - 1]} ${d}`
}

const point = (over: Partial<PriceSeen> = {}): PriceSeen => ({
  snapshot_id: 's1',
  price: 119,
  currency: 'USD',
  seen_at: '2026-12-02T15:00:00',
  seen_on: null,
  source: 'check',
  note: null,
  user_id: null,
  has_screenshot: false,
  earlier: null,
  readings: 4,
  ...over,
})

describe('the price watch, folded', () => {
  it('says how often and what it will tell you', () => {
    const none = { kind: 'none' as const, value: null }
    expect(watchSummary('off', none, money)).toBe('Off. The price is only checked when you ask.')
    expect(watchSummary('weekly', none, money)).toBe('Checked weekly. Won’t tell you anything.')
    expect(watchSummary('daily', { kind: 'drop_pct', value: 10 }, money)).toBe(
      'Checked daily. Tells you when it drops by 10%.'
    )
    expect(watchSummary('monthly', { kind: 'at_or_under', value: 99 }, money)).toBe(
      'Checked monthly. Tells you when it is $99 or less.'
    )
  })
})

describe('the duplicate notice', () => {
  it('names the item, its vendor, price and wait in one line', () => {
    const tent = makeWish({ name: 'Ultralight tent', price: 389 })
    expect(similarLine(tent, money)).toBe(
      'Ultralight tent · Trailhead Outfitters · $389 · cooling off, 20 days left'
    )
  })

  it('leaves out a vendor it does not have, and says when the wait is over', () => {
    const over = makeWish({
      vendor: null,
      cooling: { until: '2026-11-30', days_left: 0, days_past: 5 },
    })
    expect(similarLine(over, money)).toBe('Trekking poles · $119 · 5 days past its cool-off')
  })
})

describe('Price now', () => {
  // The served price now beside the price typed when it was added.
  const wish = (price_seen: PriceSeen | null, price_now = 119) =>
    makeWish({ price: 119, price_now, price_seen })

  it('has a line even before it was ever read', () => {
    expect(priceSeenLine(wish(null), money, dayMonth)).toBe(
      'Not checked yet: this is the price you entered.'
    )
  })

  it('says it has not moved only once it was read more than once', () => {
    expect(priceSeenLine(wish(point()), money, dayMonth)).toBe(
      'Checked Dec 2 · the same as when you added it'
    )
    expect(priceSeenLine(wish(point({ readings: 1 })), money, dayMonth)).toBe('Checked Dec 2')
  })

  it('says which way it moved since it was added', () => {
    expect(priceSeenLine(wish(point({ price: 99 }), 99), money, dayMonth)).toBe(
      'Checked Dec 2 · was $119'
    )
    expect(priceSeenLine(wish(point({ price: 129 }), 129), money, dayMonth)).toBe(
      'Checked Dec 2 · up from $119'
    )
  })

  // Where is typed freely ("In store", "Trailhead site"), so it stands
  // apart rather than being read on as part of a sentence.
  it('names a price seen by hand by its own day and where', () => {
    const hand = point({ source: 'hand', seen_on: '2026-11-28', note: 'In store', readings: 1 })
    expect(priceSeenLine(wish(hand), money, dayMonth)).toBe('Seen Nov 28 · In store')
  })
})

describe('the wait', () => {
  // The wait was one sentence ("Added Dec 4 · 30-day cool-off ends Jan 3 ·
  // 28 days left"), which had to be parsed to find a single date in it.
  it('while cooling: how long is left, over when it started, its length and its end', () => {
    const w = makeWish()
    expect(waitFacts(w, dayMonth)).toEqual({
      headline: '20 days left',
      facts: [
        { label: 'Added', value: 'Nov 26' },
        { label: 'Cool-off', value: '30 days' },
        { label: 'Ends', value: 'Dec 26' },
      ],
    })
    expect(waitHelp(w.cooling, dayMonth)).toBe(
      'Bought before Dec 26, it counts as bought early. Nothing more.'
    )
  })

  it('once over: how long past it, and the day it ended', () => {
    const w = makeWish({
      added_on: '2026-10-31',
      cooling: { until: '2026-11-30', days_left: 0, days_past: 5 },
    })
    const { headline, facts } = waitFacts(w, dayMonth)
    expect(headline).toBe('5 days past cool-off')
    expect(facts.at(-1)).toEqual({ label: 'Ended', value: 'Nov 30' })
    expect(waitHelp(w.cooling, dayMonth)).toBe('Bought from here, it counts as waited out.')
  })

  it('on its last day it still ends; with none, it says none', () => {
    const last = makeWish({ cooling: { until: '2026-12-06', days_left: 0, days_past: 0 } })
    expect(waitFacts(last, dayMonth)).toMatchObject({
      headline: 'Cool-off ends today',
      facts: expect.arrayContaining([{ label: 'Ends', value: 'Dec 6' }]),
    })
    const none = makeWish({ cooling: { until: null, days_left: 0, days_past: null } })
    expect(waitFacts(none, dayMonth)).toEqual({
      headline: 'No cool-off',
      facts: [
        { label: 'Added', value: 'Nov 26' },
        { label: 'Cool-off', value: 'None' },
      ],
    })
  })
})

describe('what marking it bought would read', () => {
  const figures = makeWishlistFigures({ bought_after_cooling: 8, bought_count: 9 })

  it('waited out: how long past, and the year’s tally', () => {
    const out = boughtOutcome(
      {
        ending: { on: '2026-12-05', days: 35, vs_cooling: 5, waited_out: true },
        figures,
        in_window: true,
      },
      dayMonth
    )
    expect(out).toEqual({
      title: 'Waited out, 5 days past the cool-off',
      body: 'Bought Dec 5, 35 days after you added it. That makes 8 of 9 this year bought only after the cool-off.',
      waited: true,
    })
  })

  it('early: counted as it happened, nothing more', () => {
    const out = boughtOutcome(
      {
        ending: { on: '2026-11-22', days: 22, vs_cooling: -8, waited_out: false },
        figures: makeWishlistFigures({ bought_after_cooling: 7, bought_count: 9 }),
        in_window: true,
      },
      dayMonth
    )
    expect(out.title).toBe('Bought 8 days before the cool-off ended')
    expect(out.body).toBe(
      'Counted as it happened, nothing more. It makes 7 of 9 this year bought only after the cool-off.'
    )
    expect(out.waited).toBe(false)
  })

  it('a day outside the figures’ window adds no tally it would not be in', () => {
    const out = boughtOutcome(
      {
        ending: { on: '2025-12-30', days: 30, vs_cooling: 0, waited_out: true },
        figures,
        in_window: false,
      },
      dayMonth
    )
    expect(out.title).toBe('Waited out, on the cool-off’s last day')
    expect(out.body).toBe('Bought Dec 30, 30 days after you added it.')
  })
})

describe('what letting it go would read', () => {
  it('the price not spent, and the year it joins', () => {
    const figures = makeWishlistFigures({ not_spent_total: 931, let_go_count: 5 })
    expect(letGoOutcome(119, { figures, in_window: true }, money)).toEqual({
      title: '$119 not spent',
      body: 'That brings this year to $931 not spent, across 5 things you let go.',
    })
  })

  it('one thing, all told', () => {
    const figures = makeWishlistFigures({ range: 'all', not_spent_total: 119, let_go_count: 1 })
    expect(letGoOutcome(119, { figures, in_window: true }, money).body).toBe(
      'That brings all told to $119 not spent, across 1 thing you let go.'
    )
  })
})

describe('the dialogs’ subtitles', () => {
  it('bought: vendor, added, and the cool-off', () => {
    const w = makeWish({
      added_on: '2026-10-31',
      cooling: { until: '2026-11-30', days_left: 0, days_past: 5 },
    })
    expect(boughtSubtitle(w, dayMonth)).toBe(
      'Trailhead Outfitters · added Oct 31 · cool-off ended Nov 30'
    )
  })

  it('let go: vendor, price, and how long it was on the list', () => {
    expect(letGoSubtitle(makeWish(), 35, money)).toBe(
      'Trailhead Outfitters · $119 · on the list 35 days'
    )
    expect(letGoSubtitle(makeWish({ vendor: null }), 0, money)).toBe('$119 · added today')
  })
})

describe('a tag’s counts', () => {
  it('always says how many are wanted, and the others only when there are some', () => {
    expect(tagCounts({ wanted: 2, bought: 3, let_go: 0 })).toBe('2 wanted · 3 bought')
    expect(tagCounts({ wanted: 0, bought: 1, let_go: 1 })).toBe('0 wanted · 1 bought · 1 let go')
    expect(tagCounts({ wanted: 1, bought: 0, let_go: 0 })).toBe('1 wanted')
    // A tag just made read "0 wanted", as if it counted something.
    expect(tagCounts({ wanted: 0, bought: 0, let_go: 0 })).toBe('On no items yet')
  })
})

describe('a link in the item’s header', () => {
  it('drops the scheme, www and a trailing slash, and keeps it short', () => {
    expect(linkText('https://www.trailhead.example/poles-carbon/')).toBe(
      'trailhead.example/poles-carbon'
    )
    expect(linkText(`https://trailhead.example/${'a'.repeat(60)}`)).toHaveLength(48)
    expect(linkText('not a link')).toBe('not a link')
  })
})
