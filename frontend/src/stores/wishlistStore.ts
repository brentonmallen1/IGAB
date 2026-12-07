import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PERSIST_KEYS } from './persistKeys'
import { EVERYONE, type OwnerFilter } from '../components/wishlist/wishOwner'
import type { GroupBy, PhoneView, WishSegment } from '../components/wishlist/wishlistView'

/** Cards to look at, or a table to compare across. */
export type WishlistView = 'cards' | 'table'

/** How big the cards are: fewer and larger to look at, or more and smaller
 *  to see the whole list at once. */
export type CardSize = 'big' | 'medium' | 'small'

interface WishlistState {
  /** Wanted, or one of the two ways an item ends (the History lists). */
  segment: WishSegment
  view: WishlistView
  cardSize: CardSize
  groupBy: GroupBy
  /** A member's user id, the household, or everyone. */
  whose: OwnerFilter
  priorityOnly: boolean
  /** The phone's row of chips. */
  phoneView: PhoneView
  setSegment: (segment: WishSegment) => void
  setView: (view: WishlistView) => void
  setCardSize: (size: CardSize) => void
  setGroupBy: (groupBy: GroupBy) => void
  setWhose: (whose: OwnerFilter) => void
  setPriorityOnly: (on: boolean) => void
  setPhoneView: (view: PhoneView) => void
}

/** What is kept of the wishlist's view: its layout, never a narrowing. A
 *  stored state from before version 1 passes through this too, so a
 *  remembered "whose" or "priorities only" is dropped, not restored. */
const KEPT = ['segment', 'view', 'cardSize', 'groupBy', 'phoneView'] as const

export function persistedWishlistView(
  s: Partial<WishlistState>
): Partial<Pick<WishlistState, (typeof KEPT)[number]>> {
  // Only what is there: an undefined would overwrite the default on merge.
  return Object.fromEntries(KEPT.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]))
}

/**
 * How this device shows the wishlist. View state only, never an item: it is
 * kept per device, like the Guide's and the reports' choices, and is safe to
 * clear (`RECOVERABLE_PERSIST_KEYS`). How it is laid out is kept; what
 * narrows it is not — the search box, whose items, priorities only — because
 * a page that opened already narrowed by last week's choice would look half
 * empty.
 */
export const useWishlistStore = create<WishlistState>()(
  persist(
    (set) => ({
      segment: 'wanted',
      view: 'cards',
      cardSize: 'medium',
      groupBy: 'tag',
      whose: EVERYONE,
      priorityOnly: false,
      phoneView: 'tag',
      setSegment: (segment) => set({ segment }),
      setView: (view) => set({ view }),
      setCardSize: (cardSize) => set({ cardSize }),
      setGroupBy: (groupBy) => set({ groupBy }),
      setWhose: (whose) => set({ whose }),
      setPriorityOnly: (priorityOnly) => set({ priorityOnly }),
      setPhoneView: (phoneView) => set({ phoneView }),
    }),
    {
      name: PERSIST_KEYS.wishlist,
      // 1: whose and priorityOnly stopped being kept.
      version: 1,
      partialize: (s) => persistedWishlistView(s),
      // What is kept, not a whole state: persist merges it over the defaults.
      migrate: (stored) =>
        persistedWishlistView((stored ?? {}) as Partial<WishlistState>) as WishlistState,
    }
  )
)
