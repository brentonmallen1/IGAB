import { describeDrift, describeOrphanFix } from '../api/simplefin'
import type { SyncHealth } from '../api/syncLogs'

/**
 * What is wrong with one account's bank link, from the latest sync.
 *
 * - `auth`: the bank wants the person to sign in again at SimpleFIN.
 * - `link`: the link stopped resolving, or the bank sent nothing for it.
 * - `drift`: rows arrived, but the ledger is off from the bank's balance.
 */
export type SyncFaultKind = 'auth' | 'link' | 'drift'

export interface SyncFault {
  kind: SyncFaultKind
  /** One sentence: what is wrong and where to fix it. */
  text: string
}

/** The fault in a few words, where a sentence does not fit: the accounts
 *  list's sync line and the account page's notice title. */
export const SYNC_FAULT_LABEL: Record<SyncFaultKind, string> = {
  auth: 'Bank sign-in needed',
  link: 'Bank link broken',
  drift: 'Off from the bank',
}

/** Lower wins. An account behind a lapsed sign-in also comes back with
 *  nothing served, and "sign in again" is the cause; "nothing arrived" is
 *  its symptom. A broken link outranks drift for the same reason. */
const RANK: Record<SyncFaultKind, number> = { auth: 0, link: 1, drift: 2 }

export const AUTH_FAULT_TEXT =
  'The bank needs you to sign in again at SimpleFIN — nothing new imports until then'

/**
 * Each account's sync fault, at most one, by account id.
 *
 * The one place that turns the health check into per-account faults. It was
 * built inline in the sidebar, which left out `needs_auth`, so the nav dot
 * said a bank needed signing in again while the account showed a fresh
 * cloud, and the phone's Accounts list was given no faults at all.
 */
export function syncFaultsByAccount(health: SyncHealth | undefined): Map<string, SyncFault> {
  const faults = new Map<string, SyncFault>()
  if (!health) return faults
  const offer = (accountId: string, fault: SyncFault) => {
    const held = faults.get(accountId)
    if (!held || RANK[fault.kind] < RANK[held.kind]) faults.set(accountId, fault)
  }
  for (const d of health.balance_drift) {
    offer(d.account_id, {
      kind: 'drift',
      text: `${describeDrift([d])} — fetch the last 90 days again in account settings`,
    })
  }
  // An orphan before unserved: on a tie the first stays, and the orphan's
  // sentence names the fix.
  for (const o of health.orphaned_links) {
    offer(o.account_id, {
      kind: 'link',
      text: `No longer offered by the bank — ${describeOrphanFix(o)}`,
    })
  }
  for (const u of health.unserved ?? []) {
    offer(u.account_id, {
      kind: 'link',
      text: 'The bank returned nothing for this account on the last sync — it has stopped importing',
    })
  }
  for (const e of health.needs_auth) {
    for (const id of e.account_ids ?? []) offer(id, { kind: 'auth', text: AUTH_FAULT_TEXT })
  }
  return faults
}
