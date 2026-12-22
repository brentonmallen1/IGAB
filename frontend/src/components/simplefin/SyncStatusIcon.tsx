import { Cloud, CloudAlert, CloudOff, KeyRound, RefreshCw, Unlink } from 'lucide-react'
import type { Account } from '../../types'
import type { SyncFault, SyncFaultKind } from '../../utils/syncFaults'
import './SyncStatusIcon.css'

type SyncState = 'fresh' | 'stale' | 'error' | 'syncing' | 'disabled' | 'never' | SyncFaultKind

/**
 * A fault outranks every age-based state, and is the one this used to miss.
 *
 * A re-linked bank account syncs on schedule, succeeds, and matches nothing —
 * so it stayed `fresh` for nine days while importing none of its
 * transactions. Age says only that the app asked recently, never that the
 * answer was any good.
 */
export function getSyncState(
  account: Account,
  isSyncing: boolean,
  fault: SyncFault | null = null
): SyncState {
  if (!account.simplefin_account_id) return 'disabled'
  if (!account.simplefin_sync_enabled) return 'disabled'
  if (isSyncing) return 'syncing'
  if (fault) return fault.kind
  if (!account.last_simplefin_sync_at) return 'never'
  const ageMs = Date.now() - new Date(account.last_simplefin_sync_at).getTime()
  const ageHours = ageMs / (1000 * 60 * 60)
  if (ageHours < 4) return 'fresh'
  if (ageHours < 24) return 'stale'
  return 'error'
}

/** One glyph per cause. Age only recolours the cloud; a different shape means
 *  something is wrong that a sync will not fix. */
const FAULT_GLYPH: Record<SyncFaultKind, typeof Cloud> = {
  auth: KeyRound,
  link: Unlink,
  drift: CloudAlert,
}

export function formatSyncAge(lastSyncAt: string | null): string {
  if (!lastSyncAt) return 'Never synced'
  const ageMs = Date.now() - new Date(lastSyncAt).getTime()
  const ageMin = Math.floor(ageMs / 60_000)
  if (ageMin < 2) return 'Just synced'
  if (ageMin < 60) return `Synced ${ageMin}m ago`
  const ageH = Math.floor(ageMin / 60)
  if (ageH < 24) return `Synced ${ageH}h ago`
  return `Synced ${Math.floor(ageH / 24)}d ago`
}

interface Props {
  account: Account
  isSyncing?: boolean
  onSyncClick?: (e: React.MouseEvent) => void
  /** What is wrong with this account's bank link — see `useSyncFaults`. */
  fault?: SyncFault | null
}

export function SyncStatusIcon({ account, isSyncing = false, onSyncClick, fault = null }: Props) {
  if (!account.simplefin_account_id) return null

  const state = getSyncState(account, isSyncing, fault)
  const faulted = fault !== null && state === fault.kind

  // No connection-wide "Last error" line: that text joins every lapsed bank
  // on the connection, so a clean account read another account's trouble.
  const tooltipLines = faulted
    ? [fault.text, formatSyncAge(account.last_simplefin_sync_at)]
    : [
        state === 'disabled'
          ? 'Sync disabled'
          : state === 'never'
            ? 'Never synced — click to sync'
            : state === 'syncing'
              ? 'Syncing…'
              : formatSyncAge(account.last_simplefin_sync_at),
        ...(state === 'stale' || state === 'error' ? ['Click to sync now'] : []),
      ]

  // A fault is not a sync button: another sync cannot sign in again or
  // relink. The tap falls through to the row, which opens the account,
  // whose notice says what to do.
  const clickable = Boolean(onSyncClick) && !faulted
  const Glyph = faulted
    ? FAULT_GLYPH[fault.kind]
    : state === 'syncing'
      ? RefreshCw
      : state === 'disabled'
        ? CloudOff
        : Cloud

  return (
    <span
      className={`sync-status-icon sync-status-icon--${state}`}
      onClick={clickable ? onSyncClick : undefined}
      role={clickable ? 'button' : 'img'}
      tabIndex={clickable ? 0 : undefined}
      title={tooltipLines.join('\n')}
      aria-label={tooltipLines[0]}
    >
      <Glyph size={12} className={state === 'syncing' ? 'sync-status-icon__spin' : undefined} />
    </span>
  )
}
