/**
 * What a sync run tells the user in one line.
 *
 * The case that matters: a re-linked bank account stopped matching anything,
 * and this line read "Imported 0, skipped 586" — identical to a quiet morning
 * with nothing new. Nine days passed before anyone looked closer.
 */
import { describe, expect, it } from 'vitest'

import { formatMoneyWithOptions, PRIVACY_MASK } from '../utils/money'
import { formatSyncSummary, type ConnectionSyncOutcome, type SyncAllResult } from './simplefin'

const money = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

function connection(over: Partial<ConnectionSyncOutcome> = {}): ConnectionSyncOutcome {
  return {
    connection_id: 'c1',
    imported: 0,
    skipped: 0,
    adopted: 0,
    error: null,
    orphaned_links: [],
    bank_errors: [],
    balance_drift: [],
    ...over,
  }
}

function result(over: Partial<SyncAllResult> = {}): SyncAllResult {
  return {
    imported: 0,
    skipped: 0,
    matched: 0,
    adopted: 0,
    review_queued: 0,
    cleared: 0,
    removed_pending: 0,
    kept_unreported: 0,
    connections: [connection()],
    ...over,
  }
}

describe('formatSyncSummary', () => {
  it('leads with a broken bank link instead of a skip count', () => {
    const summary = formatSyncSummary(
      result({
        skipped: 586,
        skip_reasons: { foreign_account: 586 },
        connections: [
          connection({
            skipped: 586,
            orphaned_links: [
              {
                account_id: 'a1',
                account_name: 'Harborstone Checking',
                stored_simplefin_id: 'ACT-old',
                suggested_feed_id: 'ACT-new',
                suggested_feed_name: 'HARBORSTONE EVERYDAY CHECKING',
              },
            ],
          }),
        ],
      }),
      money
    )
    expect(summary).toContain('Harborstone Checking')
    expect(summary).toContain('relink')
    expect(summary).not.toMatch(/^Imported 0/)
  })

  it('names the count when several accounts are orphaned', () => {
    const orphan = (name: string) => ({
      account_id: name,
      account_name: name,
      stored_simplefin_id: 'ACT-old',
      suggested_feed_id: null,
      suggested_feed_name: null,
    })
    const summary = formatSyncSummary(
      result({
        connections: [
          connection({ orphaned_links: [orphan('Harborstone Checking'), orphan('Savings')] }),
        ],
      }),
      money
    )
    expect(summary).toContain('2 accounts')
  })

  it('surfaces an institution that needs re-authenticating', () => {
    const summary = formatSyncSummary(
      result({
        connections: [
          connection({
            bank_errors: [
              {
                code: 'con.auth',
                message: 'Connection to Harborstone may need attention. Auth required',
                connection_id: 'MBR-1',
                needs_auth: true,
              },
            ],
          }),
        ],
      }),
      money
    )
    expect(summary).toContain('re-authenticating')
  })

  it('ignores a capped-range notice, which is ours to fix and not the user’s', () => {
    const summary = formatSyncSummary(
      result({
        imported: 3,
        connections: [
          connection({
            imported: 3,
            bank_errors: [
              { code: 'gen.api', message: 'range capped', connection_id: null, needs_auth: false },
            ],
          }),
        ],
      }),
      money
    )
    expect(summary).toBe('Imported 3')
  })

  it('says nothing new, rather than skipped, when every row was already filed', () => {
    const summary = formatSyncSummary(
      result({ skipped: 512, skip_reasons: { already_posted: 512 } }),
      money
    )
    expect(summary).toBe('Imported 0, 512 already filed')
  })

  it('says whose rows they were when every skip was an unlinked account', () => {
    const summary = formatSyncSummary(
      result({ skipped: 40, skip_reasons: { foreign_account: 40 } }),
      money
    )
    expect(summary).toContain('unlinked accounts')
  })

  it('reports adopted rows so a re-link does not look like an import', () => {
    const summary = formatSyncSummary(result({ imported: 53, adopted: 277 }), money)
    expect(summary).toContain('re-linked 277 existing')
  })

  it('still counts failed connections', () => {
    const summary = formatSyncSummary(
      result({ imported: 2, connections: [connection({ error: 'rate limited' })] }),
      money
    )
    expect(summary).toContain('1 connection could not sync')
  })

  it('reports a mixed run without a skip clause when nothing was skipped', () => {
    const summary = formatSyncSummary(result({ imported: 4, matched: 2, cleared: 1 }), money)
    expect(summary).toBe('Imported 4, matched 2, cleared 1')
  })

  it('says how far the ledger is off from the bank, after the counts', () => {
    // The missing $1,240.17: two dozen rows posted in days the sync never asked
    // for. The run that followed imported plenty and reported success.
    const summary = formatSyncSummary(
      result({
        imported: 28,
        connections: [
          connection({
            imported: 28,
            balance_drift: [
              {
                account_id: 'a1',
                account_name: 'Harborstone Checking',
                bank_balance: '8213.5500',
                ledger_cleared_balance: '9453.7200',
              },
            ],
          }),
        ],
      }),
      money
    )
    expect(summary).toMatch(/^Imported 28/)
    expect(summary).toContain('Harborstone Checking is off from the bank by $1,240.17')
    expect(summary).toContain('may not have been pulled in')
  })

  it('reads a single-connection sync the same way as a sync-all', () => {
    // The account page composed its own line for these, and it went on
    // saying "Imported 0, skipped 586" after this one learned better.
    const single = formatSyncSummary(
      {
        imported: 0,
        skipped: 586,
        skip_reasons: { foreign_account: 586 },
        matched: 0,
        adopted: 0,
        review_queued: 0,
        cleared: 0,
        removed_pending: 0,
        kept_unreported: 0,
        orphaned_links: [
          {
            account_id: 'a1',
            account_name: 'Harborstone Checking',
            stored_simplefin_id: 'ACT-old',
            suggested_feed_id: 'ACT-new',
            suggested_feed_name: 'HARBORSTONE EVERYDAY CHECKING',
          },
        ],
        bank_errors: [],
        balance_drift: [],
        error: null,
        global_used: null,
        global_remaining: null,
        account_used: null,
        account_remaining: null,
      },
      money
    )
    expect(single).toContain('Harborstone Checking')
    expect(single).toContain('relink')
  })
})

// The toast printed the gap with toLocaleString: unmasked in privacy mode,
// and in the browser's separators rather than the budget's.
describe('the drift amount in the toast', () => {
  const drifted = () =>
    result({
      imported: 1,
      connections: [
        connection({
          imported: 1,
          balance_drift: [
            {
              account_id: 'a1',
              account_name: 'Harborstone Checking',
              bank_balance: '8213.5500',
              ledger_cleared_balance: '9453.7200',
            },
          ],
        }),
      ],
    })

  it('is masked in privacy mode', () => {
    const summary = formatSyncSummary(drifted(), () => `$${PRIVACY_MASK}`)
    expect(summary).toContain(`off from the bank by $${PRIVACY_MASK}`)
    expect(summary).not.toContain('1,240.17')
  })

  it("uses the budget's currency and number format", () => {
    const eur = (n: number) => formatMoneyWithOptions(n, 'EUR', 'dot_comma')
    expect(formatSyncSummary(drifted(), eur)).toContain('off from the bank by €1.240,17')
  })
})

describe('an account linked over its own history', () => {
  // A YNAB migration, then SimpleFIN on the same account. The first sync
  // used to write an opening balance dated years back that silently absorbed
  // whatever the register and the bank disagreed about. It now writes none,
  // and this line is where the person hears why.
  const NOTE =
    'Harborstone Checking already had history from before it was linked, so no opening ' +
    'balance was written — reconcile to settle any difference with the bank.'

  it('follows the counts with the server sentence, whole', () => {
    const summary = formatSyncSummary(
      result({
        imported: 6,
        connections: [connection({ imported: 6, anchors_skipped_for_history: [NOTE] })],
      }),
      money
    )
    expect(summary).toBe(`Imported 6 — ${NOTE}`)
  })

  it('counts several rather than running on', () => {
    const summary = formatSyncSummary(
      result({
        imported: 6,
        connections: [
          connection({ anchors_skipped_for_history: [NOTE] }),
          connection({ connection_id: 'c2', anchors_skipped_for_history: [NOTE] }),
        ],
      }),
      money
    )
    expect(summary).toContain('2 accounts already had history from before they were linked')
  })

  it('gives way to a fault, which outranks a note', () => {
    const summary = formatSyncSummary(
      result({
        imported: 6,
        connections: [
          connection({
            anchors_skipped_for_history: [NOTE],
            balance_drift: [
              {
                account_id: 'a1',
                account_name: 'Harborstone Checking',
                bank_balance: '2300.0000',
                ledger_cleared_balance: '2510.0000',
              },
            ],
          }),
        ],
      }),
      money
    )
    expect(summary).toContain('is off from the bank by $210.00')
    expect(summary).not.toContain('already had history')
  })

  it('says how many pending holds dropped off, and only when some did', () => {
    expect(formatSyncSummary(result({ imported: 2, removed_pending: 1 }), money)).toBe(
      'Imported 2, 1 pending hold dropped off'
    )
    expect(formatSyncSummary(result({ imported: 2, removed_pending: 3 }), money)).toBe(
      'Imported 2, 3 pending holds dropped off'
    )
    expect(formatSyncSummary(result({ imported: 2 }), money)).toBe('Imported 2')
  })

  it('says when rows the bank no longer reports were kept', () => {
    expect(
      formatSyncSummary(result({ imported: 1, removed_pending: 2, kept_unreported: 1 }), money)
    ).toBe('Imported 1, 2 pending holds dropped off, 1 row no longer at the bank')
    expect(formatSyncSummary(result({ kept_unreported: 2 }), money)).toBe(
      'Imported 0, 2 rows no longer at the bank'
    )
  })

  it('reaches a single-connection sync too', () => {
    const single = formatSyncSummary(
      {
        imported: 6,
        skipped: 0,
        matched: 0,
        adopted: 0,
        review_queued: 0,
        cleared: 0,
        removed_pending: 0,
        kept_unreported: 0,
        orphaned_links: [],
        bank_errors: [],
        balance_drift: [],
        anchors_skipped_for_history: [NOTE],
        error: null,
        global_used: null,
        global_remaining: null,
        account_used: null,
        account_remaining: null,
      },
      money
    )
    expect(single).toBe(`Imported 6 — ${NOTE}`)
  })

  it("carries a single-connection sync's dropped holds too", () => {
    const single = formatSyncSummary(
      {
        imported: 0,
        skipped: 0,
        matched: 0,
        adopted: 0,
        review_queued: 0,
        cleared: 0,
        removed_pending: 1,
        kept_unreported: 0,
        orphaned_links: [],
        bank_errors: [],
        balance_drift: [],
        error: null,
        global_used: null,
        global_remaining: null,
        account_used: null,
        account_remaining: null,
      },
      money
    )
    expect(single).toBe('Imported 0, 1 pending hold dropped off')
  })
})
