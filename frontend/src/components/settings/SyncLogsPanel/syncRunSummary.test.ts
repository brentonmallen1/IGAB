import { describe, expect, it } from 'vitest'

import type { NoLongerReported, SyncRun, SyncRunAccount } from '../../../api/syncLogs'
import { formatMoneyWithOptions, PRIVACY_MASK } from '../../../utils/money'
import {
  accountNote,
  describeWindow,
  runHeadline,
  runVerdict,
  VERDICT_LABEL,
  windowDays,
} from './syncRunSummary'

const money = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

function run(over: Partial<SyncRun> = {}): SyncRun {
  return {
    id: 'r1',
    connection_id: null,
    trigger: 'global',
    status: 'ok',
    window_start: null,
    window_end: null,
    duration_ms: 100,
    error: null,
    bank_errors: [],
    orphaned_links: [],
    balance_drift: [],
    refused_anchors: [],
    feed_txn_count: 0,
    imported: 0,
    skipped: 0,
    skip_reasons: {},
    matched: 0,
    adopted: 0,
    cleared: 0,
    review_queued: 0,
    removed_pending: 0,
    anchored: 0,
    change_batch_id: null,
    undone_at: null,
    created_at: '2026-09-16T01:00:00Z',
    attention: [],
    ...over,
  }
}

function gone(action: NoLongerReported['action'], n: number): NoLongerReported[] {
  return Array.from({ length: n }, (_, i) => ({
    transaction_id: `t${action}${i}`,
    account_id: 'a1',
    date: '2026-09-14',
    payee: 'Harborstone Inn',
    amount: '-120.0000',
    sync_id: `hold-${i}`,
    kind: action === 'removed' ? 'pending_hold' : 'posted',
    action,
  }))
}

describe('a run that found rows the bank no longer reports', () => {
  it('says how many holds dropped off', () => {
    expect(runHeadline(run({ imported: 2, removed_pending: 1 }), money)).toBe(
      '2 imported, 1 pending hold dropped off'
    )
    expect(runHeadline(run({ removed_pending: 2 }), money)).toBe('2 pending holds dropped off')
  })

  it('counts the rows it kept from the run record, not the ones that came back', () => {
    const headline = runHeadline(
      run({ no_longer_reported: [...gone('kept', 2), ...gone('reported_again', 3)] }),
      money
    )
    expect(headline).toBe('2 rows no longer at the bank')
  })

  it('says nothing about it when there was nothing', () => {
    expect(runHeadline(run({ imported: 2, no_longer_reported: [] }), money)).toBe('2 imported')
  })
})

const DRIFT = {
  account_id: 'a1',
  account_name: 'Harborstone Checking',
  bank_balance: '8213.5500',
  ledger_cleared_balance: '9453.7200',
}

const ORPHAN = {
  account_id: 'a1',
  account_name: 'Harborstone Checking',
  stored_simplefin_id: 'ACT-old',
  suggested_feed_id: 'ACT-new',
  suggested_feed_name: 'HARBORSTONE EVERYDAY CHECKING',
}

describe('runVerdict', () => {
  it('calls a run with an orphaned link broken, even though it succeeded', () => {
    // The whole point: this run's status was "ok" for nine days.
    expect(
      runVerdict(
        run({
          status: 'ok',
          orphaned_links: [ORPHAN],
          skipped: 586,
          attention: ['orphaned_links', 'unserved'],
        })
      )
    ).toBe('broken')
  })

  it('distinguishes a quiet run from a working one', () => {
    expect(runVerdict(run({ skipped: 512, skip_reasons: { already_posted: 512 } }))).toBe('quiet')
    expect(runVerdict(run({ imported: 3 }))).toBe('worked')
  })

  it('calls an undone run undone, whatever it did', () => {
    expect(runVerdict(run({ imported: 28, undone_at: '2026-09-18T00:30:00Z' }))).toBe('undone')
  })

  it('counts an adoption as work, not quiet', () => {
    expect(runVerdict(run({ adopted: 277 }))).toBe('worked')
  })

  it('calls a run that left a reconciled account off from the bank broken', () => {
    // Imported 28 and reported success, with 24 rows still missing.
    expect(
      runVerdict(run({ imported: 28, balance_drift: [DRIFT], attention: ['balance_drift'] }))
    ).toBe('broken')
  })

  it('calls a run whose only fault is a lapsed sign-in broken, not worked or quiet', () => {
    // The server says what needs attention; the verdict no longer leans on
    // the status string, which an older run or another path may not set.
    const lapsed = {
      code: 'con.auth',
      message: 'Harborstone may need attention. Auth required',
      connection_id: 'CON-harborstone',
      needs_auth: true,
    }
    expect(
      runVerdict(
        run({ status: 'ok', bank_errors: [lapsed], imported: 2, attention: ['needs_auth'] })
      )
    ).toBe('broken')
    expect(
      runVerdict(run({ status: 'ok', bank_errors: [lapsed], attention: ['needs_auth'] }))
    ).toBe('broken')
  })

  it('calls a run with an account the bank sent nothing for broken', () => {
    expect(runVerdict(run({ imported: 4, attention: ['unserved'] }))).toBe('broken')
  })

  it('leaves a run whose only note is the 90-day range cap quiet or worked', () => {
    const capped = {
      code: 'gen.api',
      message: 'Requested date range exceeds limit of 90 days and was capped.',
      connection_id: null,
      needs_auth: false,
    }
    expect(runVerdict(run({ bank_errors: [capped] }))).toBe('quiet')
    expect(runVerdict(run({ bank_errors: [capped], imported: 3 }))).toBe('worked')
  })

  it('reports failure and rate limiting separately', () => {
    expect(runVerdict(run({ status: 'error', attention: ['failed'] }))).toBe('failed')
    expect(runVerdict(run({ status: 'rate_limited' }))).toBe('limited')
  })

  // The server decides a run failed (`domain/sync_attention.py`); the pill
  // reads that, not its own copy of the rule.
  it('reads failure from the served attention', () => {
    expect(runVerdict(run({ status: 'ok', attention: ['failed'] }))).toBe('failed')
  })
})

describe('runHeadline', () => {
  it('names the account instead of counting skips', () => {
    expect(runHeadline(run({ orphaned_links: [ORPHAN], skipped: 586 }), money)).toContain(
      'Harborstone Checking'
    )
  })

  it('counts accounts when several are orphaned', () => {
    const headline = runHeadline(
      run({ orphaned_links: [ORPHAN, { ...ORPHAN, account_name: 'B' }] }),
      money
    )
    expect(headline).toContain('2 accounts')
  })

  it('says nothing new rather than showing zeroes', () => {
    expect(runHeadline(run({ skipped: 12 }), money)).toBe('Nothing new')
  })

  it('lists what a working run did', () => {
    expect(runHeadline(run({ imported: 53, adopted: 277 }), money)).toBe(
      '53 imported, 277 re-linked'
    )
  })

  it('leads with the gap when the ledger is off from the bank', () => {
    expect(runHeadline(run({ imported: 28, balance_drift: [DRIFT] }), money)).toContain(
      'off from the bank by $1,240.17'
    )
  })

  it('formats the gap as the budget does, masked in privacy mode', () => {
    const eur = (n: number) => formatMoneyWithOptions(n, 'EUR', 'dot_comma')
    expect(runHeadline(run({ balance_drift: [DRIFT] }), eur)).toContain('by €1.240,17')
    const masked = () => `$${PRIVACY_MASK}`
    expect(runHeadline(run({ balance_drift: [DRIFT] }), masked)).toContain(`by $${PRIVACY_MASK}`)
  })
})

describe('describeWindow', () => {
  it('names the start date, which is where a gap shows', () => {
    // The run that missed 24 rows posted on the 8th and 9th asked from the 11th.
    const text = describeWindow(
      run({ window_start: '2026-09-11T12:00:00Z', created_at: '2026-09-16T12:00:00Z' })
    )
    expect(text).toMatch(/Sep 11 → now \(5 days\)/)
  })

  it('is null when no window was recorded', () => {
    expect(describeWindow(run())).toBeNull()
  })
})

describe('windowDays', () => {
  it('reports the width the bridge was asked for', () => {
    expect(
      windowDays(run({ window_start: '2026-09-11T01:00:00Z', created_at: '2026-09-16T01:00:00Z' }))
    ).toBe(5)
  })

  it('shows an over-cap request, which the bridge silently caps', () => {
    const days = windowDays(
      run({ window_start: '2020-07-22T00:00:00Z', created_at: '2026-09-16T01:00:00Z' })
    )
    expect(days).toBeGreaterThan(90)
  })

  it('is null when no window was recorded', () => {
    expect(windowDays(run())).toBeNull()
  })
})

describe('accountNote', () => {
  function account(over: Partial<SyncRunAccount> = {}): SyncRunAccount {
    return {
      account_id: 'a1',
      account_name: 'Harborstone Checking',
      simplefin_account_id: 'ACT-old',
      feed_txn_count: 5,
      feed_oldest_date: null,
      feed_newest_date: null,
      imported: 0,
      adopted: 0,
      reidentified: false,
      orphaned: false,
      bank_balance: null,
      ledger_cleared_balance: null,
      balance_agrees: null,
      ...over,
    }
  }

  it('flags an orphaned account with what to do', () => {
    expect(accountNote(account({ orphaned: true }))).toContain('relink')
  })

  it('flags an account the feed returned nothing for', () => {
    expect(accountNote(account({ feed_txn_count: 0 }))).toContain('returned nothing')
  })

  it('explains an adoption', () => {
    expect(accountNote(account({ reidentified: true }))).toContain('adopted')
  })

  it('says when the ledger did not match the bank', () => {
    expect(accountNote(account({ balance_agrees: false }))).toContain('does not match')
  })

  it('stays quiet when they agreed', () => {
    expect(accountNote(account({ balance_agrees: true }))).toBeNull()
  })

  it('stays quiet when one of the figures was unknown', () => {
    // Null is not a disagreement. Treating it as one would warn on every
    // account whose bank reported no balance.
    expect(accountNote(account({ balance_agrees: null }))).toBeNull()
  })

  it('says nothing about an ordinary account', () => {
    expect(accountNote(account())).toBeNull()
  })
})

describe('a refused opening balance', () => {
  // A first sync that would have left a liability holding money. The one
  // outcome the drift line structurally cannot report, because an anchor is
  // the row that defines drift to be zero — the check reads its own output.
  const REFUSAL =
    'Sapphire Visa: the bank reports 2,690.00 on an account that owes money, so no opening ' +
    'balance was written against its register of -200.00. This usually means the feed reports ' +
    'debts as positive — reconcile the account or check the sign of its imported rows.'

  it('is broken, not quiet', () => {
    expect(runVerdict(run({ refused_anchors: [REFUSAL], attention: ['refused_anchors'] }))).toBe(
      'broken'
    )
  })

  it('shows the server sentence whole, so the account is named', () => {
    const headline = runHeadline(run({ refused_anchors: [REFUSAL] }), money)
    expect(headline).toContain('Sapphire Visa')
    expect(headline).toContain('reconcile')
  })

  it('counts them when several accounts were refused', () => {
    expect(runHeadline(run({ refused_anchors: [REFUSAL, REFUSAL] }), money)).toBe(
      '2 accounts could not be given an opening balance'
    )
  })

  it('outranks drift, which it would otherwise hide', () => {
    const headline = runHeadline(run({ refused_anchors: [REFUSAL], balance_drift: [DRIFT] }), money)
    expect(headline).toContain('Sapphire Visa')
  })

  it('leaves an ordinary run alone', () => {
    expect(runVerdict(run({ imported: 3, refused_anchors: [] }))).toBe('worked')
  })
})

describe('an opening balance skipped for history', () => {
  // The account already held rows from before the fetch window, so the first
  // sync wrote no anchor. Nothing is wrong; the log still says why.
  const NOTE =
    'Harborstone Checking already had history from before it was linked, so no opening ' +
    'balance was written — reconcile to settle any difference with the bank.'

  it('is not a fault', () => {
    expect(runVerdict(run({ imported: 6, anchors_skipped_for_history: [NOTE] }))).toBe('worked')
  })

  it('follows the counts with the server sentence', () => {
    expect(runHeadline(run({ imported: 6, anchors_skipped_for_history: [NOTE] }), money)).toBe(
      `6 imported — ${NOTE}`
    )
  })

  it('still says why on a run that imported nothing', () => {
    expect(runHeadline(run({ anchors_skipped_for_history: [NOTE] }), money)).toBe(
      `Nothing new — ${NOTE}`
    )
  })

  it('reads a run recorded before the field existed', () => {
    expect(runHeadline(run({ imported: 6 }), money)).toBe('6 imported')
  })
})

describe('a lapsed sign-in in the headline', () => {
  const lapse = (message: string) => ({
    code: 'con.auth',
    message,
    connection_id: 'CON-1',
    needs_auth: true,
  })
  const capped = { code: 'gen.api', message: 'capped', connection_id: null, needs_auth: false }

  // A run that imported two rows while a bank's sign-in lapsed read "2
  // imported" beside a broken pill, which said nothing of why.
  it("says the bridge's words for one lapse", () => {
    const r = run({ imported: 2, bank_errors: [capped, lapse('Harborstone: Auth required')] })
    expect(runHeadline(r, money)).toBe('Harborstone: Auth required — fix it at SimpleFIN')
  })

  it('counts several', () => {
    const r = run({ bank_errors: [lapse('a'), lapse('b')] })
    expect(runHeadline(r, money)).toBe('2 banks need signing in again at SimpleFIN')
  })

  it('leaves the range cap out of the headline', () => {
    expect(runHeadline(run({ imported: 2, bank_errors: [capped] }), money)).toBe('2 imported')
  })
})

describe('VERDICT_LABEL', () => {
  it('names a broken run by what it asks of the person', () => {
    expect(VERDICT_LABEL.broken).toBe('needs attention')
  })
})
