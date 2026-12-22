import { describeDrift, describeOrphanFix } from '../api/simplefin'
import type { RefusedAnchor, SyncHealth } from '../api/syncLogs'
import type { FormatMoney } from './money'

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
  /** The sync run that found it, so Sync Logs can open that run. */
  runId?: string | null
}

/** The fault in a few words, where a sentence does not fit: the accounts
 *  list's sync line and the account page's notice title. */
export const SYNC_FAULT_LABEL: Record<SyncFaultKind, string> = {
  auth: 'Bank sign-in needed',
  link: 'Bank link broken',
  drift: 'Off from the bank',
}

/** A refused opening balance's cause, where a row has room for a few words. */
export const REFUSED_ANCHOR_LABEL = 'No opening balance'

/** Lower wins. An account behind a lapsed sign-in also comes back with
 *  nothing served, and "sign in again" is the cause; "nothing arrived" is
 *  its symptom. A broken link outranks drift for the same reason. */
const RANK: Record<SyncFaultKind, number> = { auth: 0, link: 1, drift: 2 }

export const AUTH_FAULT_TEXT =
  'The bank needs you to sign in again at SimpleFIN — nothing new imports until then'

/** The bridge's own words ("Auth required", "Broken. Please click Adjust.")
 *  say which kind of lapse this is; every lapse read the same canned
 *  sentence before. */
export function authFaultText(message: string): string {
  return message ? `${message} — fix it at SimpleFIN` : AUTH_FAULT_TEXT
}

/**
 * Each account's sync fault, at most one, by account id.
 *
 * The one place that turns the health check into per-account faults. It was
 * built inline in the sidebar, which left out `needs_auth`, so the nav dot
 * said a bank needed signing in again while the account showed a fresh
 * cloud, and the phone's Accounts list was given no faults at all.
 */
export function syncFaultsByAccount(
  health: SyncHealth | undefined,
  formatMoney: FormatMoney
): Map<string, SyncFault> {
  const faults = new Map<string, SyncFault>()
  if (!health) return faults
  const offer = (accountId: string, fault: SyncFault) => {
    const held = faults.get(accountId)
    if (!held || RANK[fault.kind] < RANK[held.kind]) faults.set(accountId, fault)
  }
  for (const d of health.balance_drift) {
    offer(d.account_id, {
      kind: 'drift',
      text: `${describeDrift([d], formatMoney)} — fetch the last 90 days again in account settings`,
      runId: d.run_id,
    })
  }
  // An orphan before unserved: on a tie the first stays, and the orphan's
  // sentence names the fix.
  for (const o of health.orphaned_links) {
    offer(o.account_id, {
      kind: 'link',
      text: `No longer offered by the bank — ${describeOrphanFix(o)}`,
      runId: o.run_id,
    })
  }
  for (const u of health.unserved ?? []) {
    offer(u.account_id, {
      kind: 'link',
      text: 'The bank returned nothing for this account on the last sync — it has stopped importing',
      runId: u.run_id,
    })
  }
  for (const e of health.needs_auth) {
    const fault: SyncFault = { kind: 'auth', text: authFaultText(e.message), runId: e.run_id }
    for (const id of e.account_ids ?? []) offer(id, fault)
  }
  return faults
}

/** One line of what the nav's dot is about: what needs a person, and where.
 *  Sync Logs draws them as a banner, the dot as its tooltip. */
export interface AttentionRow {
  key: string
  /** Who it is about: the account's name, or the connection's where
   *  several are listed; null for a finding tied to neither. */
  account: string | null
  label: string | null
  text: string
  /** The run that found it, so the banner can open it. */
  runId: string | null
}

/**
 * What the nav's dot is about, from the health check that lights it: one
 * row per affected account, by name, with its fault from
 * `syncFaultsByAccount` (the rule the sidebar's cloud draws), and one per
 * refused opening balance on an account; then each connection whose sync
 * failed, each lapse tied to no account here, and each refusal recorded
 * before refusals named their account. The dot lit while Sync Logs said
 * nothing.
 */
export function attentionRows(
  health: SyncHealth | undefined,
  {
    accounts: names,
    connections,
    formatMoney,
  }: {
    /** Account names by id. */
    accounts: ReadonlyMap<string, string>
    /** Connection labels by id (`connectionNames`). */
    connections: ReadonlyMap<string, string>
    formatMoney: FormatMoney
  }
): AttentionRow[] {
  if (!health) return []
  const served = new Map<string, string>()
  for (const e of [
    ...health.balance_drift,
    ...health.orphaned_links,
    ...health.unserved,
    ...health.refused_anchors,
  ]) {
    if (e.account_id && e.account_name) served.set(e.account_id, e.account_name)
  }
  const nameOf = (id: string) => names.get(id) ?? served.get(id) ?? 'An account'
  const rows: AttentionRow[] = []
  for (const [id, fault] of syncFaultsByAccount(health, formatMoney)) {
    rows.push({
      key: `account:${id}`,
      account: nameOf(id),
      label: SYNC_FAULT_LABEL[fault.kind],
      text: fault.text,
      runId: fault.runId ?? null,
    })
  }
  // Its own row beside the account's fault: the sentence says what was
  // declined and what to do, which no link or drift text covers.
  const legacy: RefusedAnchor[] = []
  for (const r of health.refused_anchors) {
    if (!r.account_id) {
      legacy.push(r)
      continue
    }
    rows.push({
      key: `refused:${r.account_id}:${r.run_id}`,
      account: nameOf(r.account_id),
      label: REFUSED_ANCHOR_LABEL,
      text: r.text,
      runId: r.run_id,
    })
  }
  rows.sort((a, b) => (a.account ?? '').localeCompare(b.account ?? ''))
  for (const f of health.failed) {
    rows.push({
      key: `failed:${f.connection_id}`,
      account: connections.get(f.connection_id) ?? null,
      label: 'Sync failed',
      text: f.error ?? 'The last sync could not finish',
      runId: f.run_id,
    })
  }
  health.needs_auth.forEach((e, i) => {
    if ((e.account_ids ?? []).length > 0) return
    rows.push({
      key: `lapse:${i}`,
      account: null,
      label: SYNC_FAULT_LABEL.auth,
      text: authFaultText(e.message),
      runId: e.run_id ?? null,
    })
  })
  legacy.forEach((r, i) => {
    rows.push({
      key: `refused:${r.run_id}:${i}`,
      account: (r.connection_id && connections.get(r.connection_id)) || null,
      label: REFUSED_ANCHOR_LABEL,
      text: r.text,
      runId: r.run_id,
    })
  })
  return rows
}

/** A warning dot's tooltip: the headline, then one affected account per
 *  line. The nav's dot was one sentence that named no account. */
export function attentionTooltip(rows: AttentionRow[], headline: string): string {
  const lines = rows.map((r) => `${r.account ?? 'A bank'} — ${r.label ?? r.text}`)
  return [headline, ...lines].join('\n')
}
