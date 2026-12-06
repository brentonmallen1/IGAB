import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PERSIST_KEYS } from './persistKeys'
import { EVERYONE, type OwnerFilter } from '../components/wishlist/wishOwner'
import type { GroupBy, PhoneView, WishSegment } from '../components/wishlist/wishlistView'

/** Cards to look at, or a table to compare across. */
export type WishlistView = 'cards' | 'table'

interface WishlistState {
  /** Wanted, or one of the two ways an item ends (the History lists). */
  segment: WishSegment
  view: WishlistView
  groupBy: GroupBy
  /** A member's user id, the household, or everyone. */
  whose: OwnerFilter
  priorityOnly: boolean
  /** The phone's row of chips. */
  phoneView: PhoneView
  setSegment: (segment: WishSegment) => void
  setView: (view: WishlistView) => void
  setGroupBy: (groupBy: GroupBy) => void
  setWhose: (whose: OwnerFilter) => void
  setPriorityOnly: (on: boolean) => void
  setPhoneView: (view: PhoneView) => void
}

/**
 * How this device shows the wishlist. View state only, never an item: it is
 * kept per device, like the Guide's and the reports' choices, and is safe to
 * clear (`RECOVERABLE_PERSIST_KEYS`). The search box is not kept — a page
 * that opened already narrowed by last week's words would look half empty.
 */
export const useWishlistStore = create<WishlistState>()(
  persist(
    (set) => ({
      segment: 'wanted',
      view: 'cards',
      groupBy: 'tag',
      whose: EVERYONE,
      priorityOnly: false,
      phoneView: 'tag',
      setSegment: (segment) => set({ segment }),
      setView: (view) => set({ view }),
      setGroupBy: (groupBy) => set({ groupBy }),
      setWhose: (whose) => set({ whose }),
      setPriorityOnly: (priorityOnly) => set({ priorityOnly }),
      setPhoneView: (phoneView) => set({ phoneView }),
    }),
    {
      name: PERSIST_KEYS.wishlist,
      partialize: (s) => ({
        segment: s.segment,
        view: s.view,
        groupBy: s.groupBy,
        whose: s.whose,
        priorityOnly: s.priorityOnly,
        phoneView: s.phoneView,
      }),
    }
  )
)
