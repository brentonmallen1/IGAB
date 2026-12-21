import toast from 'react-hot-toast'
import { apiErrorMessage } from '../api/client'
import {
  formatSyncSummary,
  useRefetchSimpleFINAccount,
  useSimpleFINConnections,
} from '../api/simplefin'
import { useFormatters } from './useFormatters'

/** What a trigger needs from the hook: the action, and whether it is running. */
export interface RefetchHandle {
  run: () => void
  isPending: boolean
}

/** The trigger's label, one wording for every place that offers it. While
 *  it runs the trigger is `busy` (a spinner beside the same words). */
export const REFETCH_LABEL = 'Fetch the last 90 days again'

/**
 * "Fetch the last 90 days again" for one account — one implementation for
 * the two places that offer it: the account's settings dialog, and the
 * bank line under the account header when a gap has stood still long enough
 * to mean rows never arrived (backend: domain/bank_balance.drift_persists).
 *
 * Safe at any time: rows the register already holds re-stamp or skip, and
 * only what is missing imports. `available` is false when no bank is linked
 * or there is no account yet, so a trigger can hide itself rather than do
 * nothing.
 */
export function useRefetchAccountWindow(
  accountId: string | null | undefined,
  budgetId: string | null
) {
  const { data: connections = [] } = useSimpleFINConnections(budgetId)
  const refetch = useRefetchSimpleFINAccount(accountId ?? null, budgetId)
  const { formatMoney } = useFormatters()
  // Which connection to ask is the server's to say: the account's own.
  const available = connections.length > 0 && Boolean(accountId)

  async function run() {
    if (!available || refetch.isPending) return
    try {
      const result = await refetch.mutateAsync()
      if (result.error) toast.error(result.error)
      else toast.success(formatSyncSummary(result, formatMoney))
    } catch (err) {
      // A 409 says the account is not tied to a bank yet, and what settles it.
      toast.error(apiErrorMessage(err, 'Could not reach the bank — try again in a moment'))
    }
  }

  const handle: RefetchHandle = { run: () => void run(), isPending: refetch.isPending }
  return { ...handle, available }
}
