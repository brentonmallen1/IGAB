import toast from 'react-hot-toast'
import { apiErrorMessage } from '../api/client'
import { formatSyncSummary, useSyncSimpleFINAccount } from '../api/simplefin'
import { useFormatters } from './useFormatters'
import type { Account } from '../types'

/**
 * "Sync this account, now" — one implementation for the three places that
 * offer it: the sidebar's cloud, the Accounts page's cloud, and the Sync
 * button on the account itself.
 *
 * There were three, and they had drifted: each sent the budget's FIRST
 * connection, so with two banks one bank's account went to the other's feed;
 * the two lists said "Synced Checking" where the account page named a broken
 * link; and the lists refused on a quota read off that same first
 * connection. Which connection, and whether its quota allows it, are the
 * server's to say — a refusal comes back in its words.
 */
export function useSyncAccount(budgetId: string | null) {
  const sync = useSyncSimpleFINAccount(budgetId)
  const { formatMoney } = useFormatters()
  const syncingAccountId = sync.isPending ? sync.variables : undefined

  /** The one-line summary, or null when the run failed or did not start. */
  async function run(account: Account): Promise<string | null> {
    if (!account.simplefin_account_id || sync.isPending) return null
    try {
      const result = await sync.mutateAsync(account.id)
      if (result.error) {
        toast.error(result.error)
        return null
      }
      const summary = formatSyncSummary(result, formatMoney)
      if (result.orphaned_links.length > 0 || result.balance_drift.length > 0) {
        toast.error(summary)
      } else {
        toast.success(summary)
      }
      return summary
    } catch (err) {
      toast.error(apiErrorMessage(err, `Could not sync ${account.name} — check your connection`))
      return null
    }
  }

  return {
    run,
    isPending: sync.isPending,
    /** Which account is syncing, for the spinning cloud. */
    syncingAccountId,
  }
}
