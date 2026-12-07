import type { PageReading, Wish, WishStatus, WishTag } from '../../api/wishlist'
import { sumAmounts } from '../../utils/money'
import { isOwnedBy, type OwnerFilter } from './wishOwner'

/**
 * Which items the page shows and how it groups them. Presentation only:
 * every fact used here (status, priority, envelope, tags, cool-off) is
 * served, and nothing is re-derived — this only filters, orders and groups.
 */

/** The page's three lists: wanted, and the two ways an item ends. */
export type WishSegment = WishStatus

export type GroupBy = 'tag' | 'vendor' | 'envelope' | 'whose' | 'none'

/** The phone's one row of chips: a filter, two groupings, or newest first. */
export type PhoneView = 'priority' | 'tag' | 'vendor' | 'newest'

export function segmentCounts(items: Wish[]): Record<WishSegment, number> {
  const counts: Record<WishSegment, number> = { wanted: 0, bought: 0, let_go: 0 }
  for (const w of items) counts[w.status] += 1
  return counts
}

/** The search box looks through what a person would remember about an
 *  item: its name, where from, the notes, and why they are waiting (or why
 *  they let it go). */
export function matchesSearch(wish: Wish, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [wish.name, wish.vendor, wish.notes, wish.wait_reason, wish.let_go_reason].some((text) =>
    (text ?? '').toLowerCase().includes(q)
  )
}

export interface WishFilter {
  query: string
  whose: OwnerFilter
  priorityOnly: boolean
}

export function filterWishes(items: Wish[], { query, whose, priorityOnly }: WishFilter): Wish[] {
  return items.filter(
    (w) =>
      isOwnedBy(w.owner_user_id, whose) &&
      (!priorityOnly || w.is_priority) &&
      matchesSearch(w, query)
  )
}

/** Newest first by the day it was added; the name breaks a tie, so the
 *  order never depends on what the server happened to send first. */
function newestFirst(a: Wish, b: Wish): number {
  return b.added_on.localeCompare(a.added_on) || a.name.localeCompare(b.name)
}

/** Priorities first, then newest first. */
export function priorityFirst(items: Wish[]): Wish[] {
  return [...items].sort(
    (a, b) => Number(b.is_priority) - Number(a.is_priority) || newestFirst(a, b)
  )
}

export function newestOnTop(items: Wish[]): Wish[] {
  return [...items].sort(newestFirst)
}

/** How an ended item sorts: most recently ended first. */
export function recentlyEnded(items: Wish[]): Wish[] {
  const ended = (w: Wish) => w.bought_on ?? w.let_go_on ?? ''
  return [...items].sort((a, b) => ended(b).localeCompare(ended(a)) || newestFirst(a, b))
}

export interface WishGroup {
  key: string
  /** The heading; empty for the one group of an ungrouped list. */
  name: string
  items: Wish[]
  /** What the group's items cost altogether. */
  total: number
}

export interface GroupContext {
  tags: WishTag[]
  ownerName: (ownerId: string | null) => string
}

/** The group a list with nothing to group by is drawn as: one, untitled. */
const NO_GROUP = 'all'
/** Where an item with none of the grouped thing goes ("No tag"). */
const NONE = '\u0000none'

/** The groups an item belongs to, as [key, heading] pairs. */
function groupsOf(
  wish: Wish,
  by: Exclude<GroupBy, 'none'>,
  ctx: GroupContext,
  tagName: Map<string, string>
): [string, string][] {
  switch (by) {
    case 'tag': {
      // An item with several tags is listed under each of them: a tag says
      // what a want is for, and a tent for "Outdoors" and "Gifts" is looked
      // for under both. So a tag's group total is that tag's, and the groups
      // can add up to more than the list.
      const named = wish.tag_ids.filter((id) => tagName.has(id))
      return named.length ? named.map((id) => [id, tagName.get(id)!]) : [[NONE, 'No tag']]
    }
    case 'vendor': {
      const vendor = wish.vendor?.trim()
      return vendor ? [[vendor.toLowerCase(), vendor]] : [[NONE, 'No vendor']]
    }
    case 'envelope':
      return wish.envelope
        ? [[wish.envelope.category_id, wish.envelope.name]]
        : [[NONE, 'No envelope']]
    case 'whose':
      // The household is the "none of anyone's" group, so it comes last.
      return [
        wish.owner_user_id === null
          ? [NONE, ctx.ownerName(null)]
          : [wish.owner_user_id, ctx.ownerName(wish.owner_user_id)],
      ]
  }
}

/**
 * `items` grouped, in the order they arrive within each group (the caller
 * sorts first). Groups are alphabetical, and the group for items with none of
 * the thing ("No tag", "No envelope", the household) comes last.
 */
export function groupWishes(items: Wish[], by: GroupBy, ctx: GroupContext): WishGroup[] {
  if (by === 'none') {
    return items.length ? [{ key: NO_GROUP, name: '', items, total: sumPrices(items) }] : []
  }
  const tagName = new Map(ctx.tags.map((t) => [t.id, t.name]))
  const groups = new Map<string, { name: string; items: Wish[] }>()
  for (const wish of items) {
    for (const [key, name] of groupsOf(wish, by, ctx, tagName)) {
      const group = groups.get(key) ?? { name, items: [] }
      group.items.push(wish)
      groups.set(key, group)
    }
  }
  return [...groups.entries()]
    .sort(
      ([ka, a], [kb, b]) =>
        Number(ka === NONE) - Number(kb === NONE) || a.name.localeCompare(b.name)
    )
    .map(([key, g]) => ({ key, name: g.name, items: g.items, total: sumPrices(g.items) }))
}

export function sumPrices(items: Wish[]): number {
  return sumAmounts(items.map((w) => w.total_now))
}

/** The phone's chips, as the list they draw: Priority narrows to the
 *  priorities, By tag and By vendor group, Newest is one list newest first. */
export function phoneList(items: Wish[], view: PhoneView, ctx: GroupContext): WishGroup[] {
  switch (view) {
    case 'priority':
      return groupWishes(priorityFirst(items.filter((w) => w.is_priority)), 'none', ctx)
    case 'tag':
    case 'vendor':
      return groupWishes(priorityFirst(items), view, ctx)
    case 'newest':
      return groupWishes(newestOnTop(items), 'none', ctx)
  }
}

/** The priced readings in the order they were taken, in the latest one's
 *  currency: a price in another currency is not on the same line. */
export function sparklinePoints(readings: PageReading[]): { at: string; price: number }[] {
  const priced = readings
    .filter((r): r is PageReading & { price: number } => r.price !== null)
    .sort((a, b) => a.seen_at.localeCompare(b.seen_at))
  const currency = priced.at(-1)?.currency ?? null
  return priced
    .filter((r) => r.currency === currency)
    .map((r) => ({ at: r.seen_at, price: r.price }))
}
