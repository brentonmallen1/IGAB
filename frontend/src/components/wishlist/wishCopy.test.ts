import { describe, expect, it } from 'vitest'
import type { PageReading } from '../../api/wishlist'
import { makeWish, makeWishlistFigures } from '../../test-utils/factories'
import {
  atYourMark,
  boughtFigure,
  cadenceText,
  coolingProgress,
  coolingShort,
  coolingText,
  coolOffSetting,
  days,
  daysToBuyLabel,
  alreadyBoughtLine,
  boughtCountLine,
  eachLine,
  groupMeta,
  markHelp,
  partialPurchaseText,
  priceHistorySummary,
  cadenceSavedText,
  lastCheckedOn,
  letGoAfterText,
  letGoCountFigure,
  letGoDuringFigure,
  notSpentFigure,
  headerFacts,
  phoneSummary,
  trendText,
  waitedText,
  watchStatusLine,
  windowLabel,
} from './wishCopy'

const money = (n: number) => `$${n.toLocaleString('en-US')}`

const ending = (days: number | null, vs_cooling: number | null) => ({
  on: '2026-11-01',
  days,
  vs_cooling,
  waited_out: vs_cooling !== null && vs_cooling >= 0,
})

describe('days', () => {
  it('says one day, and every other count in days', () => {
    expect([days(0), days(1), days(12)]).toEqual(['0 days', '1 day', '12 days'])
  })
})

describe('the cool-off, in words', () => {
  const running = { until: '2026-12-18', days_left: 12, days_past: null }
  const past = { until: '2026-12-01', days_left: 0, days_past: 5 }
  const endsToday = { until: '2026-12-06', days_left: 0, days_past: 0 }
  const none = { until: null, days_left: 0, days_past: null }

  it('under a card', () => {
    expect(coolingText(running)).toBe('Cooling off · 12 days left')
    expect(coolingText(past)).toBe('5 days past its cool-off')
    expect(coolingText(endsToday)).toBe('Cool-off ended today')
    expect(coolingText(none)).toBe('No cool-off')
  })

  it('in a table cell or beside a vendor', () => {
    expect(coolingShort(running)).toBe('12 days left')
    expect(coolingShort({ ...past, days_past: 1 })).toBe('1 day past cool-off')
    expect(coolingShort(endsToday)).toBe('Cool-off ends today')
    expect(coolingShort(none)).toBe('No cool-off')
  })
})

describe('coolingProgress', () => {
  it('is how much of its own length has run', () => {
    const wish = makeWish({
      cooling_days: 30,
      cooling: { until: 'x', days_left: 12, days_past: null },
    })
    expect(coolingProgress(wish)).toBeCloseTo(0.6)
  })

  it('is full once it has ended, and for a zero-day cool-off', () => {
    expect(
      coolingProgress({ cooling_days: 30, cooling: { until: 'x', days_left: 0, days_past: 3 } })
    ).toBe(1)
    expect(
      coolingProgress({ cooling_days: 0, cooling: { until: 'x', days_left: 0, days_past: 0 } })
    ).toBe(1)
  })

  it('is nothing to draw with no cool-off', () => {
    expect(
      coolingProgress({
        cooling_days: null,
        cooling: { until: null, days_left: 0, days_past: null },
      })
    ).toBeNull()
  })

  it('never runs below empty: days left beyond its length (a put back) is empty', () => {
    expect(
      coolingProgress({ cooling_days: 10, cooling: { until: 'x', days_left: 14, days_past: null } })
    ).toBe(0)
  })
})

describe('trendText', () => {
  // The price now (served) against the price typed when it was added.
  it('"was" when it came down, "up from" when it went up', () => {
    expect(trendText({ price: 429, price_now: 389 }, money)).toBe('was $429')
    expect(trendText({ price: 649, price_now: 699 }, money)).toBe('up from $649')
  })

  it('says nothing while the price now is the price added at', () => {
    expect(trendText({ price: 389, price_now: 389 }, money)).toBeNull()
  })
})

describe('waitedText', () => {
  it('the days, and how they sat against the cool-off', () => {
    expect(waitedText(ending(44, 14))).toBe('44 days · 14 past')
    expect(waitedText(ending(24, -6))).toBe('24 days · 6 early')
    expect(waitedText(ending(30, 0))).toBe('30 days · on the last day')
  })

  it('just the days with no cool-off, a dash with no date', () => {
    expect(waitedText(ending(1, null))).toBe('1 day')
    expect(waitedText(ending(null, null))).toBe('—')
    expect(waitedText(null)).toBe('—')
  })
})

describe('letGoAfterText', () => {
  it('after how long, or the same day', () => {
    expect(letGoAfterText(ending(12, -18))).toBe('after 12 days')
    expect(letGoAfterText(ending(0, -30))).toBe('the day it was added')
    expect(letGoAfterText(ending(null, null))).toBeNull()
  })
})

describe('summaries', () => {
  it('the header reads one figure per column, with what qualifies it in a note', () => {
    const f = makeWishlistFigures({
      range: 'year',
      bought_count: 8,
      bought_after_cooling: 7,
      not_spent_total: 812,
      let_go_count: 4,
      waiting: { count: 8, total: 2306, cooling: 5, past_cooling: 3 },
    })
    expect(headerFacts(f, money)).toEqual([
      { key: 'cooling', label: 'Cooling off', value: '5', note: 'of 8 wanted' },
      { key: 'wanted', label: 'Wanted altogether', value: '$2,306', note: 'at today’s prices' },
      { key: 'bought', label: 'Bought this year', value: '8', note: '7 after the cool-off' },
      { key: 'not_spent', label: 'Not spent this year', value: '$812', note: '4 things let go' },
    ])
  })

  it('an empty list says so in the notes, and all time drops "this year"', () => {
    const f = makeWishlistFigures({ range: 'all' })
    expect(headerFacts(f, money).map((x) => [x.label, x.value, x.note])).toEqual([
      ['Cooling off', '0', 'nothing wanted'],
      ['Wanted altogether', '$0', 'at today’s prices'],
      ['Bought', '0', 'nothing yet'],
      ['Not spent', '$0', 'nothing let go yet'],
    ])
  })

  it('the phone header has the short form', () => {
    expect(phoneSummary({ count: 2, total: 2306, cooling: 1, past_cooling: 1 })).toBe(
      '2 wanted · 1 cooling off'
    )
  })

  it('a group heading counts items and their total', () => {
    expect(groupMeta(2, 508, money)).toBe('2 items · $508')
    expect(groupMeta(1, 119, money)).toBe('1 item · $119')
  })
})

describe('the figures', () => {
  const f = makeWishlistFigures({
    bought_after_cooling: 7,
    bought_count: 8,
    not_spent_total: 812,
    let_go_count: 4,
    let_go_during_cooling: 3,
  })

  it('bought after the cool-off, with the window or without', () => {
    expect(boughtFigure(f)).toEqual({
      value: '7 of 8',
      label: 'bought only after the cool-off this year',
    })
    expect(boughtFigure({ ...f, range: 'all' }).label).toBe(
      'bought only after the cool-off all told'
    )
    expect(boughtFigure(f, { inWindow: false }).label).toBe('bought only after the cool-off')
  })

  it('nothing bought is None, not "0 of 0"', () => {
    expect(boughtFigure(makeWishlistFigures())).toEqual({
      value: 'None',
      label: 'bought this year',
    })
  })

  it('not spent, and how many were let go', () => {
    expect(notSpentFigure(f, money)).toEqual({ value: '$812', label: 'not spent: 4 things let go' })
    expect(notSpentFigure(makeWishlistFigures(), money).label).toBe('not spent: nothing let go yet')
    expect(letGoCountFigure({ ...f, let_go_count: 1 })).toEqual({
      value: '1 thing',
      label: 'let go',
    })
  })

  it('let go during the cool-off', () => {
    expect(letGoDuringFigure(f)).toEqual({ value: '3 of 4', label: 'let go during the cool-off' })
    expect(letGoDuringFigure(makeWishlistFigures()).value).toBe('None')
  })

  it('the days-to-buy labels and the setting beside them', () => {
    expect(daysToBuyLabel('shortest', 'Desk lamp')).toBe('shortest · Desk lamp')
    expect(coolOffSetting(30)).toBe('your cool-off is 30 days')
    expect(coolOffSetting(1)).toBe('your cool-off is 1 day')
    expect(coolOffSetting(0)).toBe('you have no cool-off')
  })
})

describe('cadenceText', () => {
  it('words each price-check cadence', () => {
    expect(cadenceText('off')).toBe('Off')
    expect(cadenceText('weekly')).toBe('Weekly')
  })
})

describe('windowLabel', () => {
  const dayMonth = (iso: string) => iso.slice(5)

  it('this year runs from Jan 1 of the reader’s year to their today', () => {
    expect(windowLabel('year', '2026-12-06', dayMonth)).toBe('This year · 01-01 – 12-06')
  })

  it('all time says so', () => {
    expect(windowLabel('all', '2026-12-06', dayMonth)).toBe('All time')
  })
})

describe('atYourMark', () => {
  const reached = { reached: true, reached_at: '2026-12-05T09:40:00Z', for_viewer: true }
  const money = (n: number) => `$${n.toFixed(2)}`
  const seen = (price: number) => ({
    snapshot_id: 's1',
    note: 'In store',
    user_id: 'u-jane',
    has_screenshot: false,
    price,
    currency: 'USD',
    seen_at: '2026-12-05T09:40:00Z',
    seen_on: null,
    source: 'hand',
    earlier: null,
    readings: 1,
  })

  it('shows for someone the mark is for, once it is reached', () => {
    expect(atYourMark(makeWish({ mark: reached }), money)).toBe('At your mark')
  })

  it('names no second price: the price beside it is the one that reached it', () => {
    // A $300 Dutch oven marked at $280, seen in a shop at $275: the card
    // shows the price now, $275, so the badge needs no price of its own.
    const oven = makeWish({ mark: reached, price: 300, price_now: 275, price_seen: seen(275) })
    expect(atYourMark(oven, money)).toBe('At your mark')
  })

  it('names the reading only when it is not the price now', () => {
    // A reading in another currency is not the price now (`price_now`).
    const oven = makeWish({ mark: reached, price: 300, price_now: 300, price_seen: seen(275) })
    expect(atYourMark(oven, money)).toBe('At your mark · $275.00')
  })

  it('never for someone else’s item, though its mark is reached', () => {
    // Jane’s camera at her mark, seen by Sam: the wishlist does not point out
    // that someone else’s want became affordable.
    expect(atYourMark(makeWish({ mark: { ...reached, for_viewer: false } }), money)).toBeNull()
  })

  it('not before it is reached, nor once the item has ended', () => {
    expect(atYourMark(makeWish(), money)).toBeNull()
    expect(atYourMark(makeWish({ mark: reached, status: 'bought' }), money)).toBeNull()
  })
})

describe('the price watch line', () => {
  const dayMonth = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const reading = (over: Partial<PageReading>): PageReading => ({
    id: 'r',
    url: 'https://trailhead.example/poles',
    final_url: 'https://trailhead.example/poles',
    title: null,
    price: 119,
    currency: 'USD',
    via: 'direct',
    source: 'check',
    has_screenshot: false,
    seen_at: '2026-12-02T15:00:00',
    seen_on: null,
    note: null,
    user_name: null,
    ...over,
  })

  it('the last check is the newest page reading, never a price entered by hand', () => {
    const hand = reading({ source: 'hand', seen_on: '2026-12-04', seen_at: '2026-12-04T23:59:00' })
    expect(lastCheckedOn([hand, reading({})])).toBe('2026-12-02')
    expect(lastCheckedOn([hand])).toBeNull()
    expect(lastCheckedOn([])).toBeNull()
  })

  it('says when it was checked and when it will be next', () => {
    expect(watchStatusLine('2026-12-02', 'weekly', '2026-12-09', dayMonth)).toBe(
      'Checked Dec 2 · next check Dec 9'
    )
  })

  it('a cadence just set: not checked yet, first check tomorrow', () => {
    expect(watchStatusLine(null, 'daily', '2026-12-07', dayMonth)).toBe(
      'Not checked yet · first check Dec 7'
    )
  })

  it('with the cadence off, only when it was last read, if ever', () => {
    expect(watchStatusLine('2026-12-02', 'off', null, dayMonth)).toBe('Checked Dec 2')
    expect(watchStatusLine(null, 'off', null, dayMonth)).toBeNull()
  })
})

// The item's toast said "Checked weekly, first tomorrow": a day the client
// made up, while the server schedules the next check (`next_check_on`).
describe('cadenceSavedText', () => {
  const dayMonth = (d: string) => d.slice(5)

  it('says the next check the server scheduled', () => {
    expect(cadenceSavedText('weekly', '2026-12-09', dayMonth)).toBe(
      'Checked weekly · next check 12-09'
    )
  })

  it('claims no day when the server named none', () => {
    expect(cadenceSavedText('daily', null, dayMonth)).toBe('Checked daily')
  })

  it('off is off', () => {
    expect(cadenceSavedText('off', null, dayMonth)).toBe('Price checks off')
  })
})

describe('how many', () => {
  const money = (n: number) => `$${n.toFixed(2)}`

  it('names the price of one beside a total of several, and nothing for one', () => {
    expect(eachLine({ quantity: 2, price_now: 59.5 }, money)).toBe('2 × $59.50')
    expect(eachLine({ quantity: 1, price_now: 59.5 }, money)).toBeNull()
  })

  it('a partial purchase says what stays', () => {
    expect(partialPurchaseText(2, 3)).toBe('1 stays wanted, its cool-off and priority as they are.')
    expect(partialPurchaseText(1, 3)).toMatch(/^2 stay wanted/)
  })

  it('a purchase says how many it was, and nothing for one', () => {
    expect(boughtCountLine({ quantity: 2 })).toBe('2 bought')
    expect(boughtCountLine({ quantity: 1 })).toBeNull()
  })

  it('an item says how many were bought from it, counting only its own purchases', () => {
    const items = [
      { bought_from_id: 'mugs', status: 'bought' as const, quantity: 1 },
      { bought_from_id: 'mugs', status: 'bought' as const, quantity: 2 },
      { bought_from_id: 'poles', status: 'bought' as const, quantity: 4 },
      { bought_from_id: null, status: 'wanted' as const, quantity: 5 },
    ]
    expect(alreadyBoughtLine('mugs', items)).toBe('3 bought already')
    expect(alreadyBoughtLine('tent', items)).toBeNull()
  })

  it('the mark’s help says the envelope must cover all of them', () => {
    expect(markHelp('Jane', 'Hobbies', 2)).toBe(
      'A dot shows for Jane when the price of one hits the mark and Hobbies covers all 2'
    )
    expect(markHelp(null, null, 1)).toBe(
      'A dot shows for everyone when the price of one hits the mark and the envelope covers it'
    )
    expect(markHelp(undefined, null, 1)).toMatch(/^A dot shows when/)
  })
})

describe('priceHistorySummary', () => {
  const money = (n: number) => `$${n.toFixed(2)}`

  it('says which way it went from the first reading', () => {
    expect(priceHistorySummary([{ price: 69.5 }, { price: 59.5 }], money, 'Oct 31')).toBe(
      'Down from $69.50 since Oct 31'
    )
    expect(priceHistorySummary([{ price: 49 }, { price: 59.5 }], money, 'Oct 31')).toBe(
      'Up from $49.00 since Oct 31'
    )
  })

  it('a flat line says so, with how many checks', () => {
    const flat = [{ price: 59.5 }, { price: 62 }, { price: 59.5 }]
    expect(priceHistorySummary(flat, money, 'Oct 31')).toBe('No change in 3 checks')
  })
})
