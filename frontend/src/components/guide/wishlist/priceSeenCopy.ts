import type { PriceSeen } from '../../../api/wishlist'
import { toISODate } from '../../../utils/dates'

/**
 * What a wish's readings say, in words: the price its page stated, when,
 * and which way it moved since the last different one.
 *
 * Presentation only. The trail itself — latest price, the earlier one it
 * changed from — is served (`domain/price_seen.py`) and not recomputed here.
 */

interface Fmt {
  formatMoneyIn: (amount: number, currency: string | null) => string
  formatDate: (day: string) => string
}

/** The day a reading was taken, in the viewer's own calendar. */
export function seenDay(instant: string): string {
  return toISODate(new Date(instant))
}

export function priceText(seen: PriceSeen, fmt: Fmt): { price: string; on: string } {
  return {
    price: fmt.formatMoneyIn(seen.price, seen.currency),
    on: fmt.formatDate(seenDay(seen.seen_at)),
  }
}

/** "Down from $380.00 on Dec 2", or null while it has never changed. */
export function changeText(seen: PriceSeen, fmt: Fmt): string | null {
  const before = seen.earlier
  if (!before) return null
  // Up or down only within one currency: across two it is just a change.
  const way =
    seen.currency !== before.currency
      ? 'Changed'
      : seen.price < before.price
        ? 'Down'
        : seen.price > before.price
          ? 'Up'
          : 'Changed'
  return `${way} from ${fmt.formatMoneyIn(before.price, before.currency)} on ${fmt.formatDate(
    seenDay(before.seen_at)
  )}`
}

/** The page asks less than the wish was costed at. Only in the budget's own
 *  currency: a price in another one is not comparable at a glance. */
export function belowCost(seen: PriceSeen, cost: number, budgetCurrency: string): boolean {
  return (seen.currency === null || seen.currency === budgetCurrency) && seen.price < cost
}

export const VIA_LABEL: Record<string, string> = {
  browser: 'Browser',
  flaresolverr: 'FlareSolverr',
  direct: 'Direct',
}

export const SOURCE_LABEL: Record<string, string> = {
  chat: 'Chat',
  check: 'Check now',
}

/** The site a reading came from, for a caption. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** What one fresh reading found, for a toast. */
export function readingSaid(
  reading: { price: number | null; currency: string | null },
  fmt: Pick<Fmt, 'formatMoneyIn'>
): string {
  return reading.price === null
    ? 'Read the page; it states no price.'
    : `The page says ${fmt.formatMoneyIn(reading.price, reading.currency)}.`
}
