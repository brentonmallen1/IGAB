import toast from 'react-hot-toast'
import type { BulkActionResult } from '../types'

/**
 * Surface per-item bulk failures instead of silently half-applying.
 *
 * Its own module so the payee bulk delete can say the same sentence the
 * transaction bulk actions do: payees.ts cannot import transactions.ts, which
 * re-exports from it.
 */
export function reportBulkFailures(result: BulkActionResult, actionLabel: string) {
  if (result.failed.length === 0) return
  const first = result.failed[0].reason
  const more = result.failed.length > 1 ? ` (+${result.failed.length - 1} more)` : ''
  toast.error(
    `${result.failed.length} of ${result.failed.length + result.updated.length} not ${actionLabel}: ${first}${more}`
  )
}
