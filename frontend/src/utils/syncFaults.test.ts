import { describe, expect, it } from 'vitest'
import type { SyncHealth } from '../api/syncLogs'
import { connectionNames } from '../api/simplefin'
import { formatMoneyWithOptions, getCurrencySymbol, PRIVACY_MASK } from './money'
import { attentionRows, attentionTooltip, AUTH_FAULT_TEXT, syncFaultsByAccount } from './syncFaults'

const money = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

const health = (over: Partial<SyncHealth> = {}): SyncHealth => ({
  failed: [],
  orphaned_links: [],
  needs_auth: [],
  balance_drift: [],
  refused_anchors: [],
  unserved: [],
  attention: [],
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
  needs_auth: true,
  connection_id: 'CON-1',
  run_id: 'run-7',
  ...(account_ids ? { account_ids } : {}),
})

describe('syncFaultsByAccount', () => {
  it('is empty with no health check, or a clean one', () => {
    expect(syncFaultsByAccount(undefined, money).size).toBe(0)
    expect(syncFaultsByAccount(health(), money).size).toBe(0)
  })

  it('gives each source its kind', () => {
    const faults = syncFaultsByAccount(
      health({
        balance_drift: [drift('a')],
        orphaned_links: [orphan('b')],
        unserved: [{ account_id: 'c', account_name: null }],
        needs_auth: [lapse(['d'])],
      }),
      money
    )
    expect(faults.get('a')?.kind).toBe('drift')
    expect(faults.get('a')?.text).toMatch(/off from the bank by \$40\.00/)
    expect(faults.get('b')).toEqual({
      kind: 'link',
      text: 'No longer offered by the bank — relink to "Sapphire Visa (new)"',
    })
    expect(faults.get('c')?.kind).toBe('link')
    expect(faults.get('d')).toEqual({
      kind: 'auth',
      text: 'Sign in again — fix it at SimpleFIN',
      runId: 'run-7',
    })
  })

  // Every lapse read the same canned sentence, so "Auth required" and
  // "Broken. Please click Adjust." looked alike; the bridge's words say which.
  it("carries the bridge's own words, and the canned sentence only when it sent none", () => {
    const silent = { ...lapse(['a']), message: '' }
    expect(syncFaultsByAccount(health({ needs_auth: [silent] }), money).get('a')?.text).toBe(
      AUTH_FAULT_TEXT
    )
  })

  it('points each fault at the run that found it', () => {
    const faults = syncFaultsByAccount(
      health({ unserved: [{ account_id: 'a', account_name: null, run_id: 'run-3' }] }),
      money
    )
    expect(faults.get('a')?.runId).toBe('run-3')
  })

  // The sidebar's inline map left needs_auth out: the nav dot said a bank
  // needed signing in again while the account behind it drew a fresh cloud.
  it('names the accounts behind a lapsed sign-in', () => {
    const faults = syncFaultsByAccount(health({ needs_auth: [lapse(['a', 'b'])] }), money)
    expect([...faults.keys()]).toEqual(['a', 'b'])
  })

  it('names no account for a lapse recorded before the server tied it to any', () => {
    expect(syncFaultsByAccount(health({ needs_auth: [lapse()] }), money).size).toBe(0)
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
      }),
      money
    )
    expect(faults.get('a')?.kind).toBe('auth')
    expect(faults.get('b')?.kind).toBe('link')
  })

  it('keeps the orphan sentence over the unserved one, since it names the fix', () => {
    const faults = syncFaultsByAccount(
      health({
        orphaned_links: [orphan('a')],
        unserved: [{ account_id: 'a', account_name: null }],
      }),
      money
    )
    expect(faults.get('a')?.text).toMatch(/^No longer offered by the bank/)
  })
})

// Privacy mode masked every figure but this one, and a budget kept in euros
// saw it in dollars' separators: the sidebar's cloud printed it raw.
describe('drift amounts', () => {
  it('honors privacy mode', () => {
    const masked = () => `${getCurrencySymbol('EUR')}${PRIVACY_MASK}`
    const text = syncFaultsByAccount(health({ balance_drift: [drift('a')] }), masked).get('a')?.text
    expect(text).toContain(`by €${PRIVACY_MASK}`)
    expect(text).not.toMatch(/40/)
  })

  it("honors the budget's currency and number format", () => {
    const eur = (n: number) => formatMoneyWithOptions(n, 'EUR', 'dot_comma')
    const big = { ...drift('a'), bank_balance: '2480.00', ledger_cleared_balance: '1240.00' }
    const text = syncFaultsByAccount(health({ balance_drift: [big] }), eur).get('a')?.text
    expect(text).toContain('off from the bank by €1.240,00')
  })
})

describe('connectionNames', () => {
  it('names nothing when there is one connection, as the panel shows no label', () => {
    expect(connectionNames([{ id: 'conn-1' }]).size).toBe(0)
  })

  it('names each by its place in the list when there are several', () => {
    expect([...connectionNames([{ id: 'x' }, { id: 'y' }])]).toEqual([
      ['x', 'Bank connection 1'],
      ['y', 'Bank connection 2'],
    ])
  })
})

describe('attentionRows', () => {
  const names = new Map([
    ['a', 'Harborstone Checking'],
    ['b', 'Cascade Point HYSA'],
  ])
  const labels = { accounts: names, connections: new Map<string, string>(), formatMoney: money }

  it('is empty without a health check, or with a clean one', () => {
    expect(attentionRows(undefined, labels)).toEqual([])
    expect(attentionRows(health(), labels)).toEqual([])
  })

  it('gives one row per affected account, by name, labelled, with its run', () => {
    const rows = attentionRows(
      health({
        needs_auth: [
          {
            code: 'con.auth',
            message: 'Auth required',
            connection_id: 'CON-1',
            needs_auth: true,
            account_ids: ['a'],
            run_id: 'run-2',
          },
        ],
        unserved: [{ account_id: 'b', account_name: null, run_id: 'run-1' }],
      }),
      labels
    )
    expect(rows).toEqual([
      {
        key: 'account:b',
        account: 'Cascade Point HYSA',
        label: 'Bank link broken',
        text: expect.stringMatching(/returned nothing/),
        runId: 'run-1',
      },
      {
        key: 'account:a',
        account: 'Harborstone Checking',
        label: 'Bank sign-in needed',
        text: 'Auth required — fix it at SimpleFIN',
        runId: 'run-2',
      },
    ])
  })

  it("falls back to the health check's own name for an account not listed", () => {
    const rows = attentionRows(
      health({ unserved: [{ account_id: 'z', account_name: 'Sapphire Visa', run_id: null }] }),
      labels
    )
    expect(rows[0].account).toBe('Sapphire Visa')
  })

  // An institution with no account here still lights the dot; the banner
  // must still say why, or the dot points at nothing.
  it('keeps a lapse tied to no account, and a refused opening balance', () => {
    const rows = attentionRows(
      health({
        needs_auth: [
          {
            code: 'con.auth',
            message: 'Broken. Please click Adjust.',
            connection_id: 'CON-9',
            needs_auth: true,
            account_ids: [],
            run_id: 'run-5',
          },
        ],
        refused_anchors: ['Sapphire Visa: no opening balance was written'],
      }),
      labels
    )
    expect(rows.map((r) => [r.account, r.label, r.runId])).toEqual([
      [null, 'Bank sign-in needed', 'run-5'],
      [null, null, null],
    ])
    expect(rows[1].text).toBe('Sapphire Visa: no opening balance was written')
  })

  // A run that could not reach the bank found nothing, so it reported
  // nothing: the dot stayed dark and the log's banner had no row for it.
  it('gives a failed connection a row of its own, ahead of the lapses', () => {
    const rows = attentionRows(
      health({
        failed: [{ connection_id: 'conn-1', error: 'Bridge did not answer', run_id: 'run-7' }],
        needs_auth: [
          {
            code: 'con.auth',
            message: 'Auth required',
            connection_id: 'CON-9',
            needs_auth: true,
            account_ids: [],
            run_id: 'run-5',
          },
        ],
      }),
      labels
    )
    expect(rows.map((r) => [r.account, r.label, r.text, r.runId])).toEqual([
      [null, 'Sync failed', 'Bridge did not answer', 'run-7'],
      [null, 'Bank sign-in needed', 'Auth required — fix it at SimpleFIN', 'run-5'],
    ])
  })

  // Two banks failing read as two identical rows: the error alone did not
  // say which bank to look at.
  it('names the connection a failure is on, as the SimpleFIN panel does', () => {
    const connections = connectionNames([{ id: 'conn-1' }, { id: 'conn-2' }])
    const rows = attentionRows(
      health({
        failed: [
          { connection_id: 'conn-1', error: 'Bridge timed out', run_id: 'run-1' },
          { connection_id: 'conn-2', error: 'Bridge timed out', run_id: 'run-2' },
        ],
      }),
      { ...labels, connections }
    )
    expect(rows.map((r) => r.account)).toEqual(['Bank connection 1', 'Bank connection 2'])
  })

  it('says something for a failed run that recorded no error', () => {
    const rows = attentionRows(
      health({ failed: [{ connection_id: 'conn-1', error: null, run_id: 'run-7' }] }),
      labels
    )
    expect(rows[0].text).toBe('The last sync could not finish')
  })
})

describe('attentionTooltip', () => {
  it('puts each affected account on its own line under the headline', () => {
    const tip = attentionTooltip(
      [
        {
          key: 'a',
          account: 'Harborstone Checking',
          label: 'Bank sign-in needed',
          text: 'x',
          runId: null,
        },
        {
          key: 'r',
          account: null,
          label: null,
          text: 'Sapphire Visa: no opening balance',
          runId: null,
        },
      ],
      'A bank connection needs attention — see System → Sync Logs'
    )
    expect(tip.split('\n')).toEqual([
      'A bank connection needs attention — see System → Sync Logs',
      'Harborstone Checking — Bank sign-in needed',
      'A bank — Sapphire Visa: no opening balance',
    ])
  })
})
