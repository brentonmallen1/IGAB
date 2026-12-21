import { AIActivityNavBadge } from '../ai/AIActivityNavBadge'
import { AttentionDot } from '../common/AttentionDot/AttentionDot'
import { useUpdateStatus } from '../../api/system'
import { useSyncAttention } from '../../hooks/useSyncFaults'
import { useAppStore } from '../../stores/appStore'
import { attentionTooltip } from '../../utils/syncFaults'
import type { NavId } from './navDestinations'
import { WISHLIST_DOT_LABEL, useWishlistDot } from './wishlistDot'

/**
 * What a destination wears beside its name, wherever the nav is listed.
 *
 * One component for the sidebar and the phone's More sheet. They each had
 * their own, and the sheet's copy never learned about the sync-fault dot —
 * so a bank link that had stopped importing was flagged on a desktop and
 * silent on the phone, which is where it is most likely to be noticed late.
 */
export function NavBadge({ id }: { id: NavId }) {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const updateAvailable = useUpdateStatus().data?.update_available === true
  const syncAttention = useSyncAttention(budgetId)
  const wishlistDot = useWishlistDot()

  if (id === 'ai-activity') return <AIActivityNavBadge />
  if (id === 'wishlist') {
    return wishlistDot ? <AttentionDot tone="info" label={WISHLIST_DOT_LABEL} /> : null
  }
  if (id !== 'system') return null
  // A fault outranks an update: one needs fixing, the other is an offer.
  if (syncAttention) {
    return (
      <span
        className="count-badge count-badge--dot count-badge--warning"
        title={attentionTooltip(
          syncAttention,
          'A bank connection needs attention — see System → Sync Logs'
        )}
      />
    )
  }
  if (updateAvailable) {
    return (
      <span
        className="count-badge count-badge--dot count-badge--accent"
        title="Update available — see System → Updates"
      />
    )
  }
  return null
}
