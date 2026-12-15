import { describe, expect, it } from 'vitest'
import type { SyncHealth } from '../api/syncLogs'
import { AUTH_FAULT_TEXT, syncFaultsByAccount } from './syncFaults'

const health = (over: Partial<SyncHealth> = {}): SyncHealth => ({
  orphaned_links: [],
  needs_auth: [],
  balance_drift: [],
  refused_anchors: [],
  unserved: [],
  last_run_at: null,
  ...over,
})

const drift = (account_id: string) => ({
  account_id,
  account_name: 'Harborstone Checking',
  bank_balance: '1240.00',
  ledger_cleared_balance: '1200.00',
})
const orphan = (account_id: string) => ({
  account_id,
  account_name: 'Sapphire Visa',
  stored_simplefin_id: 'ACT-old',
  suggested_feed_id: 'ACT-new',
  suggested_feed_name: 'Sapphire Visa (new)',
})
const lapse = (account_ids?: string[]) => ({
  code: 'con.auth',
  message: 'Sign in again',
  connection_id: 'CON-1',
  ...(account_ids ? { account_ids } : {}),
})

describe('syncFaultsByAccount', () => {
  it('is empty with no health check, or a clean one', () => {
    expect(syncFaultsByAccount(undefined).size).toBe(0)
    expect(syncFaultsByAccount(health()).size).toBe(0)
  })

  it('gives each source its kind', () => {
    const faults = syncFaultsByAccount(
      health({
        balance_drift: [drift('a')],
        orphaned_links: [orphan('b')],
        unserved: [{ account_id: 'c', account_name: null }],
        needs_auth: [lapse(['d'])],
      })
    )
    expect(faults.get('a')?.kind).toBe('drift')
    expect(faults.get('a')?.text).toMatch(/off from the bank by 40\.00/)
    expect(faults.get('b')).toEqual({
      kind: 'link',
      text: 'No longer offered by the bank — relink to "Sapphire Visa (new)"',
    })
    expect(faults.get('c')?.kind).toBe('link')
    expect(faults.get('d')).toEqual({ kind: 'auth', text: AUTH_FAULT_TEXT })
  })

  // The sidebar's inline map left needs_auth out: the nav dot said a bank
  // needed signing in again while the account behind it drew a fresh cloud.
  it('names the accounts behind a lapsed sign-in', () => {
    const faults = syncFaultsByAccount(health({ needs_auth: [lapse(['a', 'b'])] }))
    expect([...faults.keys()]).toEqual(['a', 'b'])
  })

  it('names no account for a lapse recorded before the server tied it to any', () => {
    expect(syncFaultsByAccount(health({ needs_auth: [lapse()] })).size).toBe(0)
  })

  // A lapsed account also comes back unserved; the sign-in is the cause.
  it('ranks a sign-in above a broken link, and a broken link above drift', () => {
    const faults = syncFaultsByAccount(
      health({
        balance_drift: [drift('a'), drift('b')],
        unserved: [
          { account_id: 'a', account_name: null },
          { account_id: 'b', account_name: null },
        ],
        needs_auth: [lapse(['a'])],
      })
    )
    expect(faults.get('a')?.kind).toBe('auth')
    expect(faults.get('b')?.kind).toBe('link')
  })

  it('keeps the orphan sentence over the unserved one, since it names the fix', () => {
    const faults = syncFaultsByAccount(
      health({
        orphaned_links: [orphan('a')],
        unserved: [{ account_id: 'a', account_name: null }],
      })
    )
    expect(faults.get('a')?.text).toMatch(/^No longer offered by the bank/)
  })
})
