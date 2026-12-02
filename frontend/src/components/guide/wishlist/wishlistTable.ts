import type { Wish, WishlistProject } from '../../../api/wishlist'
import { fundingLabel } from './wishlistCopy'

/**
 * The wishlist as rows: everything on it at once, one line each.
 *
 * Presentation only, like wishlistView.ts. Every figure is the served one —
 * a wish's reach is `reach`, never recomputed — and the cells are worded
 * here so the table and its tests cannot drift from each other.
 */

interface Fmt {
  formatMoney: (n: number) => string
  formatDate: (s: string) => string
}

export interface WishRow {
  id: string
  name: string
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
}

/** The reach, cut down to what fits a cell. The card's sentence explains
 *  itself; a column header does that job here. */
export function reachCell(w: Wish, fmt: Fmt): string {
  if (w.funding.mode === 'none' || !w.reach || w.reach.state === 'unlinked') return 'No envelope'
  switch (w.reach.state) {
    case 'now':
      return 'Now'
    case 'months': {
      const n = w.reach.months ?? 0
      return w.reach.date ? fmt.formatDate(w.reach.date) : `${n} ${n === 1 ? 'month' : 'months'}`
    }
    case 'no_rate':
      return 'No pace'
  }
}

export function wishRows(wishes: Wish[], projects: WishlistProject[], fmt: Fmt): WishRow[] {
  const projectName = new Map(projects.map((p) => [p.id, p.name]))
  return wishes.map((w) => ({
    id: w.id,
    name: w.name,
    pinned: w.is_priority,
    project: w.project_id ? (projectName.get(w.project_id) ?? null) : null,
    cost: fmt.formatMoney(w.cost),
    reach: reachCell(w, fmt),
    reachNow: w.reach?.state === 'now' && w.funding.mode !== 'none',
    envelope:
      w.funding.mode === 'none' || !w.funding.category_name
        ? '—'
        : fundingLabel(w).replace(/^from /, ''),
    coolingUntil: w.cooling && w.cooling_until ? fmt.formatDate(w.cooling_until) : null,
    why: w.wait_reason,
    added: fmt.formatDate(w.added_on),
  }))
}
