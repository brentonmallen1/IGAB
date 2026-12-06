import type { PriceSeen, Wish, WishCooling, WishEnding, WishlistFigures } from '../../api/wishlist'

/**
 * The wishlist's words, from served facts alone. The server decides every
 * figure here — days left and past in the cool-off, days from adding to the
 * ending, the figures — and this only words them, so the cards, the table,
 * the phone list and the History tables cannot count one item two ways.
 *
 * Formatters are passed in, so each function is a pure function of its
 * inputs (the privacy mask and the number format are the caller's).
 */

type Money = (amount: number) => string

/** "1 day", "12 days". */
export function days(n: number): string {
  return `${n} ${n === 1 ? 'day' : 'days'}`
}

function things(n: number): string {
  return `${n} ${n === 1 ? 'thing' : 'things'}`
}

function items(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`
}

/** Under a card: "Cooling off · 12 days left", "5 days past its cool-off". */
export function coolingText(cooling: WishCooling): string {
  if (cooling.until === null) return 'No cool-off'
  if (cooling.days_left > 0) return `Cooling off · ${days(cooling.days_left)} left`
  if (!cooling.days_past) return 'Cool-off ended today'
  return `${days(cooling.days_past)} past its cool-off`
}

/** In a table cell or beside a vendor on a phone: "12 days left",
 *  "5 days past cool-off". */
export function coolingShort(cooling: WishCooling): string {
  if (cooling.until === null) return 'No cool-off'
  if (cooling.days_left > 0) return `${days(cooling.days_left)} left`
  if (!cooling.days_past) return 'Cool-off ends today'
  return `${days(cooling.days_past)} past cool-off`
}

/**
 * How far the cool-off has run, 0 to 1, for its meter; null with none to
 * draw. From the served days left and the item's stored length, which put
 * back restarts — never from the dates, which after a put back no longer
 * count from the day it was added.
 */
export function coolingProgress(wish: Pick<Wish, 'cooling' | 'cooling_days'>): number | null {
  const { cooling, cooling_days: length } = wish
  if (cooling.until === null || length === null) return null
  if (cooling.days_left <= 0 || length <= 0) return 1
  return Math.max(0, Math.min(1, 1 - cooling.days_left / length))
}

/**
 * Which way the price its page (or someone, by hand) last stated moved:
 * "was $429" when it came down, "up from $649" when it went up; null while
 * it has never changed, and across two currencies, where it is only a change.
 * The trail itself — the latest price and the last different one — is
 * served (`domain/price_seen.py`).
 */
export function trendText(seen: PriceSeen | null, money: Money): string | null {
  const before = seen?.earlier
  if (!seen || !before || seen.currency !== before.currency) return null
  if (seen.price < before.price) return `was ${money(before.price)}`
  if (seen.price > before.price) return `up from ${money(before.price)}`
  return null
}

/** A bought item's wait: "44 days · 14 past", "24 days · 6 early",
 *  "30 days · on the last day"; just the days with no cool-off. */
export function waitedText(ending: WishEnding | null): string {
  if (!ending || ending.days === null) return '—'
  const waited = days(ending.days)
  const vs = ending.vs_cooling
  if (vs === null) return waited
  if (vs > 0) return `${waited} · ${vs} past`
  if (vs < 0) return `${waited} · ${-vs} early`
  return `${waited} · on the last day`
}

/** Under a let-go date: "after 12 days". */
export function letGoAfterText(ending: WishEnding | null): string | null {
  if (!ending || ending.days === null) return null
  return ending.days === 0 ? 'the day it was added' : `after ${days(ending.days)}`
}

/** The page's summary: "8 things you want · 5 still cooling off · $2,306
 *  altogether". */
export function summaryLine(wanted: Wish[], total: number, money: Money): string {
  if (wanted.length === 0) return 'Nothing on the list right now'
  const cooling = wanted.filter((w) => w.cooling.days_left > 0).length
  return [
    `${things(wanted.length)} you want`,
    `${cooling} still cooling off`,
    `${money(total)} altogether`,
  ].join(' · ')
}

/** The phone header's short form: "8 wanted · 5 cooling off". */
export function phoneSummary(wanted: Wish[]): string {
  const cooling = wanted.filter((w) => w.cooling.days_left > 0).length
  return `${wanted.length} wanted · ${cooling} cooling off`
}

/** "2 items · $508", beside a group's heading. */
export function groupMeta(count: number, total: number, money: Money): string {
  return `${items(count)} · ${money(total)}`
}

export interface FigureText {
  value: string
  label: string
}

/** How the window the figures cover reads, after a figure: "this year". */
function windowWords(range: WishlistFigures['range']): string {
  return range === 'year' ? 'this year' : 'all told'
}

/** "7 of 8" / "bought only after the cool-off this year". */
export function boughtFigure(f: WishlistFigures, { inWindow = true } = {}): FigureText {
  const when = inWindow ? ` ${windowWords(f.range)}` : ''
  if (f.bought_count === 0) return { value: 'None', label: `bought${when}` }
  return {
    value: `${f.bought_after_cooling} of ${f.bought_count}`,
    label: `bought only after the cool-off${when}`,
  }
}

/** "$812" / "not spent: 4 things let go". */
export function notSpentFigure(f: WishlistFigures, money: Money): FigureText {
  return {
    value: money(f.not_spent_total),
    label:
      f.let_go_count === 0
        ? 'not spent: nothing let go yet'
        : `not spent: ${things(f.let_go_count)} let go`,
  }
}

/** "4 things" / "let go". */
export function letGoCountFigure(f: WishlistFigures): FigureText {
  return { value: things(f.let_go_count), label: 'let go' }
}

/** "3 of 4" / "let go during the cool-off". */
export function letGoDuringFigure(f: WishlistFigures): FigureText {
  return {
    value: f.let_go_count === 0 ? 'None' : `${f.let_go_during_cooling} of ${f.let_go_count}`,
    label: 'let go during the cool-off',
  }
}

/** Under one of the days-to-buy figures: "shortest · Desk lamp". */
export function daysToBuyLabel(which: 'shortest' | 'longest', name: string): string {
  return `${which} · ${name}`
}

/** "your cool-off is 30 days", "you have no cool-off". */
export function coolOffSetting(coolingDays: number): string {
  return coolingDays === 0 ? 'you have no cool-off' : `your cool-off is ${days(coolingDays)}`
}

/** "Price check" in the table: how often its link's price is read. */
export function cadenceText(cadence: Wish['check_cadence']): string {
  return { off: 'Off', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[cadence]
}

/** The window the figures count, as the History board heads it: "This year ·
 *  Jan 1 – Dec 6" (`range_start`: the calendar year of the reader's today),
 *  or "All time". */
export function windowLabel(
  range: WishlistFigures['range'],
  today: string,
  formatDayMonth: (iso: string) => string
): string {
  if (range === 'all') return 'All time'
  return `This year · ${formatDayMonth(`${today.slice(0, 4)}-01-01`)} – ${formatDayMonth(today)}`
}
