import { useMemo } from 'react'
import { useSyncHealth } from '../api/syncLogs'
import { syncFaultsByAccount, type SyncFault } from '../utils/syncFaults'

/** Each account's bank-sync fault, by account id (utils/syncFaults). */
export function useSyncFaults(budgetId: string | null): Map<string, SyncFault> {
  const { data } = useSyncHealth(budgetId)
  return useMemo(() => syncFaultsByAccount(data), [data])
}
