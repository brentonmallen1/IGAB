import type {
  PageReading,
  PriceSeen,
  Wish,
  WishCooling,
  WishEnding,
  WishlistFigures,
} from '../../api/wishlist'
import { toISODate } from '../../utils/dates'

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

export function things(n: number): string {
  return `${n} ${n === 1 ? 'thing' : 'things'}`
}

function items(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`
}

/** Beside a total of several: "2 × $59.50". Null for one, where the total
 *  is the price. The total itself is served (`total_now`), never this sum. */
export function eachLine(wish: Pick<Wish, 'quantity' | 'price_now'>, money: Money): string | null {
  return wish.quantity > 1 ? `${wish.quantity} × ${money(wish.price_now)}` : null
}

/** On an item some were bought from: "2 bought already", summed over the
 *  purchases split off it (`bought_from_id`). Nothing when none were. */
export function alreadyBoughtLine(
  wishId: string,
  items: Pick<Wish, 'bought_from_id' | 'status' | 'quantity'>[]
): string | null {
  const n = items
    .filter((w) => w.bought_from_id === wishId && w.status === 'bought')
    .reduce((sum, w) => sum + w.quantity, 0)
  return n > 0 ? `${n} bought already` : null
}

/** A purchase's count beside its price: "2 bought", or nothing for one. */
export function boughtCountLine(wish: Pick<Wish, 'quantity'>): string | null {
  return wish.quantity > 1 ? `${wish.quantity} bought` : null
}

/** What a price history did, first reading to latest: "Down from $69.50",
 *  "Up from $49.00", "No change in 6 checks". `since` is the first day,
 *  already worded. */
export function priceHistorySummary(
  points: { price: number }[],
  money: Money,
  since: string
): string {
  const first = points[0].price
  const last = points.at(-1)!.price
  if (last < first) return `Down from ${money(first)} since ${since}`
  if (last > first) return `Up from ${money(first)} since ${since}`
  return `No change in ${points.length} checks`
}

/** Under the price mark: who is told, and that the envelope must cover all
 *  of them. "A dot shows for Jane when the price of one hits the mark and
 *  Hobbies covers all 2." `owner` undefined says nobody (the add form, before
 *  the item is anyone's); null is everyone's, the household's. */
export function markHelp(
  owner: string | null | undefined,
  envelope: string | null,
  quantity: number
): string {
  const who = owner === undefined ? '' : owner === null ? ' for everyone' : ` for ${owner}`
  const covers = quantity > 1 ? `covers all ${quantity}` : 'covers it'
  const where = envelope ?? 'the envelope'
  return `A dot shows${who} when the price of one hits the mark and ${where} ${covers}`
}

/** A purchase's register link: "Trailhead Outfitters, −$28.00 on Dec 6". */
export function registerLinkText(
  txn: { payee: string | null; amount: number; on: string },
  money: Money,
  dayMonth: DayMonth
): string {
  return `${txn.payee ?? 'No payee'}, ${money(txn.amount)} on ${dayMonth(txn.on)} in the register`
}

/** Under a partial purchase's outcome: "1 stays wanted, its cool-off and
 *  priority as they are." */
export function partialPurchaseText(bought: number, of: number): string {
  const left = of - bought
  return `${left} ${left === 1 ? 'stays' : 'stay'} wanted, its cool-off and priority as they are.`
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
 * draw. From the served days left and the item's stored length, never from
 * the dates: the end can be edited by hand, and the length is the item's own.
 */
export function coolingProgress(wish: Pick<Wish, 'cooling' | 'cooling_days'>): number | null {
  const { cooling, cooling_days: length } = wish
  if (cooling.until === null || length === null) return null
  if (cooling.days_left <= 0 || length <= 0) return 1
  return Math.max(0, Math.min(1, 1 - cooling.days_left / length))
}

/**
 * Which way the price moved since it was added: the price now (served,
 * `price_now`) against the price typed then — "was $429" when it came down,
 * "up from $649" when it went up; null while they are the same.
 */
export function trendText(wish: Pick<Wish, 'price' | 'price_now'>, money: Money): string | null {
  if (wish.price_now < wish.price) return `was ${money(wish.price)}`
  if (wish.price_now > wish.price) return `up from ${money(wish.price)}`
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

type Waiting = WishlistFigures['waiting']

/** Which of the header's figures, so the page can give each its icon. */
export type HeaderFactKey = 'cooling' | 'wanted' | 'bought' | 'not_spent'

export interface HeaderFact {
  key: HeaderFactKey
  label: string
  /** One figure, read large. */
  value: string
  /** What the figure is out of, or made of, in a short line under it. */
  note: string
}

/**
 * The page header's figures, a strip of columns: Cooling off "5" (of 8
 * wanted), Wanted altogether "$2,306" (at today's prices), Bought this year
 * "8" (7 after the cool-off), Not spent this year "$812" (4 things let go).
 * From the served figures alone — `waiting` is what the report's "Still
 * waiting" reads too, at the price now. Each value is one figure, so the eye
 * lands on four numbers; what qualifies it goes in the note.
 */
export function headerFacts(f: WishlistFigures, money: Money): HeaderFact[] {
  const w = f.waiting
  const when = f.range === 'year' ? ' this year' : ''
  return [
    {
      key: 'cooling',
      label: 'Cooling off',
      value: String(w.cooling),
      note: w.count === 0 ? 'nothing wanted' : `of ${w.count} wanted`,
    },
    {
      key: 'wanted',
      label: 'Wanted altogether',
      value: money(w.total),
      note: 'at today’s prices',
    },
    {
      key: 'bought',
      label: `Bought${when}`,
      value: String(f.bought_count),
      note: f.bought_count === 0 ? 'nothing yet' : `${f.bought_after_cooling} after the cool-off`,
    },
    {
      key: 'not_spent',
      label: `Not spent${when}`,
      value: money(f.not_spent_total),
      note: f.let_go_count === 0 ? 'nothing let go yet' : `${things(f.let_go_count)} let go`,
    },
  ]
}

/** The phone header's short form: "8 wanted · 5 cooling off". */
export function phoneSummary(waiting: Waiting): string {
  return `${waiting.count} wanted · ${waiting.cooling} cooling off`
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

/** One line naming an item that looks like the one being added: "Ultralight
 *  tent · Trailhead Outfitters · $389 · cooling off, 12 days left". */
export function similarLine(wish: Wish, money: Money): string {
  const { cooling } = wish
  const wait =
    cooling.until === null
      ? 'no cool-off'
      : cooling.days_left > 0
        ? `cooling off, ${days(cooling.days_left)} left`
        : coolingText(cooling).toLowerCase()
  return [wish.name, wish.vendor, money(wish.total_now), wait].filter(Boolean).join(' · ')
}

type DayMonth = (iso: string) => string

/** The local day a reading was taken: a hand price's own day, or the day
 *  of the moment the page was read. */
export function seenDay(point: Pick<PriceSeen, 'seen_on' | 'seen_at'>): string {
  return point.seen_on ?? toISODate(new Date(point.seen_at))
}

/** Under "Price now": "Checked Dec 2 · unchanged",
 *  "Seen Dec 2 in store · was $129", or that it has not been checked. */
export function priceSeenLine(
  wish: Pick<Wish, 'price' | 'price_now' | 'price_seen'>,
  money: Money,
  dayMonth: DayMonth
): string {
  const seen = wish.price_seen
  if (!seen) return 'Not checked yet: this is the price you entered.'
  const day = dayMonth(seenDay(seen))
  const when =
    seen.source === 'hand' ? `Seen ${day}${seen.note ? ` · ${seen.note}` : ''}` : `Checked ${day}`
  const trend = trendText(wish, money)
  if (trend) return `${when} · ${trend}`
  // Said once it was read more than once: one reading is just the price.
  return seen.readings > 1 ? `${when} · unchanged` : when
}

/**
 * The wait, as a headline and its facts: "28 days left" over Added Dec 4,
 * Cool-off 30 days, Ends Jan 3, If bought now: Early. Once over, "5 days
 * past cool-off", Ended Nov 30 and Waited out. The headline is the table's
 * and the phone list's own words (`coolingShort`), so the item says what its
 * row said.
 */
export function waitFacts(
  wish: Pick<Wish, 'added_on' | 'cooling' | 'cooling_days'>,
  dayMonth: DayMonth
): { headline: string; facts: { label: string; value: string }[] } {
  const { cooling } = wish
  const facts = [{ label: 'Added', value: dayMonth(wish.added_on) }]
  if (cooling.until === null) facts.push({ label: 'Cool-off', value: 'None' })
  else {
    if (wish.cooling_days !== null) {
      facts.push({ label: 'Cool-off', value: days(wish.cooling_days) })
    }
    // Ended only once it is behind you; on its last day it still ends today.
    facts.push({ label: cooling.days_past ? 'Ended' : 'Ends', value: dayMonth(cooling.until) })
  }
  // What marking it bought today would count as: early only while days are left.
  const early = cooling.until !== null && cooling.days_left > 0
  facts.push({ label: 'If bought now', value: early ? 'Early' : 'Waited out' })
  return { headline: coolingShort(cooling), facts }
}

export interface OutcomeText {
  title: string
  body: string
  waited: boolean
}

/** What marking it bought would read (the served preview): "Waited out, 5
 *  days past the cool-off" / "Bought 8 days before the cool-off ended". */
export function boughtOutcome(
  preview: { ending: WishEnding; figures: WishlistFigures; in_window: boolean },
  dayMonth: DayMonth
): OutcomeText {
  const { ending, figures, in_window: inWindow } = preview
  const vs = ending.vs_cooling
  const title =
    vs === null
      ? 'Bought, with no cool-off'
      : vs > 0
        ? `Waited out, ${days(vs)} past the cool-off`
        : vs === 0
          ? 'Waited out, on the cool-off’s last day'
          : `Bought ${days(-vs)} before the cool-off ended`
  const after =
    ending.days === null
      ? ''
      : ending.days === 0
        ? ', the day you added it'
        : `, ${days(ending.days)} after you added it`
  const tally = inWindow
    ? ` ${ending.waited_out ? 'That makes' : 'It makes'} ${figures.bought_after_cooling} of ${figures.bought_count} ${windowWords(figures.range)} bought only after the cool-off.`
    : ''
  const lead = ending.waited_out
    ? `Bought ${ending.on ? dayMonth(ending.on) : ''}${after}.`
    : 'Counted as it happened, nothing more.'
  return { title, body: `${lead}${tally}`, waited: ending.waited_out }
}

/** What letting it go would read: "$119 not spent" / "That brings this year
 *  to $931 not spent, across 5 things you let go." */
export function letGoOutcome(
  price: number,
  preview: { figures: WishlistFigures; in_window: boolean },
  money: Money
): { title: string; body: string } {
  const f = preview.figures
  const window = preview.in_window ? windowWords(f.range) : 'everything'
  return {
    title: `${money(price)} not spent`,
    body: `That brings ${window} to ${money(f.not_spent_total)} not spent, across ${things(f.let_go_count)} you let go.`,
  }
}

/** Beside a tag: "2 wanted · 3 bought", "1 wanted · 1 let go". */
export function tagCounts(tag: { wanted: number; bought: number; let_go: number }): string {
  if (!tag.wanted && !tag.bought && !tag.let_go) return 'On no items yet'
  return [
    `${tag.wanted} wanted`,
    tag.bought ? `${tag.bought} bought` : null,
    tag.let_go ? `${tag.let_go} let go` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Under a bought dialog's title: "Trailhead Outfitters · added Oct 31 ·
 *  cool-off ended Nov 30". */
export function boughtSubtitle(
  wish: Pick<Wish, 'vendor' | 'added_on' | 'cooling'>,
  dayMonth: DayMonth
): string {
  const { cooling } = wish
  const wait =
    cooling.until === null
      ? 'no cool-off'
      : cooling.days_left > 0
        ? `cool-off ends ${dayMonth(cooling.until)}`
        : `cool-off ended ${dayMonth(cooling.until)}`
  return [wish.vendor, `added ${dayMonth(wish.added_on)}`, wait].filter(Boolean).join(' · ')
}

/** Under a let-go dialog's title: "Trailhead Outfitters · $119 · on the list
 *  35 days". `onList` is served (`ending.days` of the preview). */
export function letGoSubtitle(
  wish: Pick<Wish, 'vendor' | 'total_now'>,
  onList: number | null,
  money: Money
): string {
  const since =
    onList === null ? null : onList === 0 ? 'added today' : `on the list ${days(onList)}`
  return [wish.vendor, money(wish.total_now), since].filter(Boolean).join(' · ')
}

/** A link as the item's header shows it: "trailhead.example/poles-carbon",
 *  no scheme, no "www.", at most 48 characters. */
export function linkText(url: string): string {
  let shown: string
  try {
    const u = new URL(url)
    shown = `${u.host.replace(/^www\./, '')}${u.pathname}`.replace(/\/$/, '')
  } catch {
    shown = url
  }
  return shown.length > 48 ? `${shown.slice(0, 47)}…` : shown
}

/**
 * What a card (or a row) says when it is at your mark — "At your mark" — or
 * null when it says nothing. The price beside it is the price now, which is
 * the price that reached the mark; only a reading in another currency (which
 * is not the price now) is named in the badge. The server decides both
 * halves — the mark is reached, price and envelope both (`mark.reached`), and
 * the person looking is someone it is for (`mark.for_viewer`: the owner, or
 * any member for a household item) — and this only puts them together.
 *
 * Only for them: the wishlist curbs impulse spending, and nothing in it
 * calls attention to an item because it became affordable beyond what its
 * owner asked to be told. Sam sees the household's Dutch oven at its mark;
 * he does not see Jane's camera at hers. The same people the dot beside
 * Wishlist is for.
 */
export function atYourMark(
  wish: Pick<Wish, 'status' | 'mark' | 'price_now' | 'price_seen'>,
  money: Money
): string | null {
  if (wish.status !== 'wanted' || !wish.mark.reached || !wish.mark.for_viewer) return null
  const seen = wish.price_seen
  return seen && seen.price !== wish.price_now
    ? `At your mark · ${money(seen.price)}`
    : 'At your mark'
}

/** The day its page was last read, by a check or in a chat — never a price
 *  entered by hand, which is not a check. Null until it has been read.
 *  `readings` newest first, as served. */
export function lastCheckedOn(readings: PageReading[]): string | null {
  const read = readings.find((r) => r.source !== 'hand')
  return read ? seenDay(read) : null
}

/** In the item's Price watch: "Checked Dec 2 · next check Dec 9", "Not
 *  checked yet · first check Dec 7", "Checked Dec 2" with the cadence off;
 *  null when there is nothing to say. `nextOn` is served (`next_check_on`). */
export function watchStatusLine(
  checkedOn: string | null,
  cadence: Wish['check_cadence'],
  nextOn: string | null,
  dayMonth: DayMonth
): string | null {
  const checked = checkedOn ? `Checked ${dayMonth(checkedOn)}` : null
  if (cadence === 'off' || !nextOn) return checked
  return checked
    ? `${checked} · next check ${dayMonth(nextOn)}`
    : `Not checked yet · first check ${dayMonth(nextOn)}`
}

/**
 * The toast after the cadence is changed: when the next check is, as the
 * server scheduled it (`next_check_on` on the saved item) — never a day the
 * client worked out.
 */
export function cadenceSavedText(
  cadence: Wish['check_cadence'],
  nextOn: string | null,
  dayMonth: DayMonth
): string {
  if (cadence === 'off') return 'Price checks off'
  return nextOn ? `Checked ${cadence} · next check ${dayMonth(nextOn)}` : `Checked ${cadence}`
}
