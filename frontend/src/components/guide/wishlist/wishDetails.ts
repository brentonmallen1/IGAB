import type { HandPriceIn, PageReading } from '../../../api/wishlist'
import { parseAmountInput } from '../../../utils/money'
import shared from '../../../../../shared/wish_prices.json'
import { HAND_SOURCE, VIA_LABEL, readingDay } from './priceSeenCopy'

/** How long "where it was seen" may be, once trimmed. The server's rule
 *  (`domain/price_seen.NOTE_MAX`), carried here by the shared file both test
 *  suites check. */
export const NOTE_MAX: number = shared.note_max

/**
 * A wish's price history as the details sheet shows it: the points to chart,
 * what each reading was, and the check on a price someone types in.
 *
 * Presentation only. The history is served whole — page readings and prices
 * entered by hand merged, newest first (`PageSnapshotService.for_wishes`) —
 * and nothing here decides what the latest price is; `price_seen` says that.
 */

export interface PricePoint {
  id: string
  /** The viewer's calendar day, ISO. */
  day: string
  /** Milliseconds, for a time axis. */
  t: number
  price: number
  /** Entered by hand: drawn hollow, so it reads apart from a page's. */
  hand: boolean
}

/** The priced readings, oldest first, for a chart. A reading in another
 *  currency than the budget's is left out: one axis cannot hold both. */
export function pricePoints(readings: PageReading[], budgetCurrency: string): PricePoint[] {
  return readings
    .filter((r) => r.price !== null && (r.currency === null || r.currency === budgetCurrency))
    .map((r) => {
      const day = readingDay(r)
      return {
        id: r.id,
        day,
        // A hand price sits at midday of its own day; a page reading when it
        // was read.
        t: r.seen_on ? new Date(`${r.seen_on}T12:00:00`).getTime() : new Date(r.seen_at).getTime(),
        price: r.price as number,
        hand: r.source === HAND_SOURCE,
      }
    })
    .reverse()
}

/** Only a price someone entered can be taken back; a page's reading is the
 *  record of what the page said. The server refuses the rest too. */
export function canRemove(reading: PageReading): boolean {
  return reading.source === HAND_SOURCE
}

/** Where a reading came from: "Page · Browser", or "Entered by Jane · In
 *  store". */
export function readingFrom(reading: PageReading): string {
  if (reading.source === HAND_SOURCE) {
    const who = `Entered by ${reading.user_name ?? 'someone'}`
    return reading.note ? `${who} · ${reading.note}` : who
  }
  const via = reading.via ? (VIA_LABEL[reading.via] ?? reading.via) : null
  return via ? `Page · ${via}` : 'Page'
}

export type HandPriceCheck = { ok: true; body: HandPriceIn } | { ok: false; error: string }

/** The typed price, day and note, checked the way the server will. The
 *  server decides in the end (`add_by_hand`); this only says so before a
 *  round trip, and never sends a price it could not read. */
export function checkHandPrice(
  input: { price: string; day: string; note: string },
  todayIso: string
): HandPriceCheck {
  const price = parseAmountInput(input.price)
  if (isNaN(price) || price <= 0) return { ok: false, error: 'Enter a price above zero' }
  if (!input.day) return { ok: false, error: 'Pick the day you saw it' }
  if (input.day > todayIso) {
    return { ok: false, error: "A price can't be entered for a day that hasn't come yet" }
  }
  const note = input.note.trim()
  if (note.length > NOTE_MAX) {
    return { ok: false, error: `Where it was seen can be at most ${NOTE_MAX} characters` }
  }
  return { ok: true, body: { price, seen_on: input.day, note: note || null } }
}
