import type { Wish, WishlistProject } from '../../../api/wishlist'
import { belowCost, priceText } from './priceSeenCopy'
import { coolingUntil, envelopeCell, reachAnswer } from './wishlistCopy'

/**
 * The wishlist as rows: everything on it at once, one line each.
 *
 * Presentation only, like wishlistView.ts. Every figure is the served one —
 * a wish's reach is `reach`, never recomputed — and the cells are worded
 * here so the table and its tests cannot drift from each other.
 */

interface Fmt {
  formatMoney: (n: number) => string
  formatMoneyIn: (n: number, currency: string | null) => string
  formatDate: (s: string) => string
  settings: { currencyCode: string }
}

export interface WishRow {
  id: string
  name: string
  /** Whose it is, in words; null when owners are not shown. */
  owner: string | null
  /** Pinned as a top priority. The cards float these above the list; a table
   *  keeps everything in one order, so it marks them instead. */
  pinned: boolean
  project: string | null
  cost: string
  /** How close it is, short enough for a column. */
  reach: string
  reachNow: boolean
  envelope: string
  /** The day the cooling-off ends, while it is still running. */
  coolingUntil: string | null
  why: string | null
  added: string
  /** The latest price its page stated, and the day; null until one did. */
  priceSeen: { price: string; on: string; below: boolean } | null
}

/** The reach, cut down to what fits a cell. The card's sentence explains
 *  itself; a column header does that job here. Which answer it is comes from
 *  `reachAnswer`, the same one the card's sentence is written from. */
export function reachCell(w: Wish, fmt: Fmt): string {
  const answer = reachAnswer(w)
  if (answer === 'none' || !w.reach) return 'No envelope'
  if (answer === 'now') return 'Now'
  if (answer === 'no_rate') return 'No pace'
  const n = w.reach.months ?? 0
  return w.reach.date ? fmt.formatDate(w.reach.date) : `${n} ${n === 1 ? 'month' : 'months'}`
}

export function wishRows(
  wishes: Wish[],
  projects: WishlistProject[],
  fmt: Fmt,
  owner?: (w: Wish) => string
): WishRow[] {
  const projectName = new Map(projects.map((p) => [p.id, p.name]))
  return wishes.map((w) => {
    const until = coolingUntil(w)
    return {
      id: w.id,
      name: w.name,
      owner: owner ? owner(w) : null,
      pinned: w.is_priority,
      project: w.project_id ? (projectName.get(w.project_id) ?? null) : null,
      cost: fmt.formatMoney(w.cost),
      reach: reachCell(w, fmt),
      reachNow: reachAnswer(w) === 'now',
      envelope: envelopeCell(w) ?? '—',
      coolingUntil: until ? fmt.formatDate(until) : null,
      why: w.wait_reason,
      added: fmt.formatDate(w.added_on),
      priceSeen: w.price_seen
        ? {
            ...priceText(w.price_seen, fmt),
            below: belowCost(w.price_seen, w.cost, fmt.settings.currencyCode),
          }
        : null,
    }
  })
}
