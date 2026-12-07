import { useGuideOverview } from '../../api/guide'
import { useWishlistAttention } from '../../api/wishlist'
import { useAppStore } from '../../stores/appStore'

/** What the dot beside Wishlist says: a price someone is watching reached
 *  their mark, and the envelope it would come out of holds enough. The
 *  server decides it, for this person (`dot_visible_to`). No count. */
export const WISHLIST_DOT_LABEL = 'A price you’re watching reached your mark'

/** Whether the dot beside Wishlist shows for the person signed in. With the
 *  wishlist switched off it is never asked for — nothing polls for a page
 *  that is not in the menu — and a dot already fetched does not show. */
export function useWishlistDot(): boolean {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: overview } = useGuideOverview(budgetId)
  const on = wishlistSwitchedOn(overview?.preferences.wishlist)
  return useWishlistAttention(budgetId, on).data?.dot === true && on
}

/**
 * Whether the wishlist is on, from the served preference (`undefined` while
 * the Guide's overview loads). Optimistic, like the menu entry: the wishlist
 * ships on, so the rarer wrong guess is one question asked while loading.
 */
export function wishlistSwitchedOn(preference: boolean | undefined): boolean {
  return preference ?? true
}

/** A destination's name as a screen reader hears it, with what its dot says
 *  when it shows one — for the links that name themselves (`aria-label`),
 *  which a dot inside them cannot add to. */
export function navLabel(label: string, dot: string | null): string {
  return dot ? `${label}, ${dot.charAt(0).toLowerCase()}${dot.slice(1)}` : label
}
