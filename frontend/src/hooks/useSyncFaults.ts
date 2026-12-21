import { useMemo } from 'react'
import { useAccounts } from '../api/accounts'
import { connectionNames, useSimpleFINConnections } from '../api/simplefin'
import { hasSyncFault, useSyncHealth } from '../api/syncLogs'
import { useFormatters } from './useFormatters'
import {
  attentionRows,
  syncFaultsByAccount,
  type AttentionRow,
  type SyncFault,
} from '../utils/syncFaults'

/** Each account's bank-sync fault, by account id (utils/syncFaults). */
export function useSyncFaults(budgetId: string | null): Map<string, SyncFault> {
  const { data } = useSyncHealth(budgetId)
  const { formatMoney } = useFormatters()
  return useMemo(() => syncFaultsByAccount(data, formatMoney), [data, formatMoney])
}

/** What the nav's dot is about, one row each (utils/syncFaults), or null
 *  when the dot is dark. The dot, its tooltip, System's Sync Logs entry and
 *  the Sync Logs banner all read this, so they cannot disagree. */
export function useSyncAttention(budgetId: string | null): AttentionRow[] | null {
  const { data: health } = useSyncHealth(budgetId)
  const { data: accounts } = useAccounts(budgetId)
  const { data: connections } = useSimpleFINConnections(budgetId)
  const { formatMoney } = useFormatters()
  return useMemo(() => {
    if (!hasSyncFault(health)) return null
    return attentionRows(health, {
      accounts: new Map((accounts ?? []).map((a) => [a.id, a.name])),
      connections: connectionNames(connections ?? []),
      formatMoney,
    })
  }, [health, accounts, connections, formatMoney])
}
