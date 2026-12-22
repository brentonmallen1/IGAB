/**
 * The nav's dot lit with the right tooltip, and System → Sync Logs had
 * nothing calling attention to why: every run looked alike until opened one
 * by one. The banner names each affected account and opens the run that
 * found it.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SyncHealth, SyncRun, SyncRunDetail } from '../../../api/syncLogs'
import { SyncLogsPanel } from './SyncLogsPanel'

const state = vi.hoisted(() => ({
  runs: [] as SyncRun[],
  health: undefined as SyncHealth | undefined,
  connections: [{ id: 'conn-1' }] as { id: string }[],
}))

vi.mock('../../../api/syncLogs', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/syncLogs')>()
  return {
    ...real,
    useSyncRuns: () => ({ data: { runs: state.runs, total_count: state.runs.length } }),
    useSyncHealth: () => ({ data: state.health }),
    useSyncRun: (_: string, runId: string) => ({
      data: { ...state.runs.find((r) => r.id === runId), accounts: [] } as SyncRunDetail,
      isLoading: false,
    }),
    useUndoSyncRun: () => ({ mutateAsync: vi.fn(), isPending: false }),
  }
})
vi.mock('../../../api/simplefin', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/simplefin')>()
  return { ...real, useSimpleFINConnections: () => ({ data: state.connections }) }
})
vi.mock('../../../api/accounts', () => ({
  useAccounts: () => ({
    data: [
      { id: 'acct-h', name: 'Harborstone Checking' },
      { id: 'acct-c', name: 'Cascade Point HYSA' },
    ],
  }),
}))
vi.mock('../../../stores/appStore', () => ({
  useAppStore: (pick: (s: { currentBudgetId: string }) => unknown) =>
    pick({ currentBudgetId: 'b1' }),
}))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatMoney: (n: number) => String(n) }),
}))

function run(over: Partial<SyncRun>): SyncRun {
  return {
    id: 'r',
    connection_id: 'conn-1',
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
    created_at: '2026-12-20T09:00:00Z',
    attention: [],
    ...over,
  }
}

const lapse = {
  code: 'con.auth',
  message: 'Connection to Harborstone may need attention. Auth required',
  connection_id: 'CON-h',
  needs_auth: true,
}
const capped = {
  code: 'gen.api',
  message: 'Requested date range exceeds limit of 90 days and was capped.',
  connection_id: null,
  needs_auth: false,
}

beforeEach(() => {
  state.connections = [{ id: 'conn-1' }]
  state.runs = [
    run({
      id: 'run-new',
      trigger: 'account',
      bank_errors: [lapse, capped],
      attention: ['needs_auth'],
    }),
    run({ id: 'run-old', created_at: '2026-12-19T09:00:00Z', attention: ['unserved'] }),
  ]
  state.health = {
    failed: [],
    orphaned_links: [],
    needs_auth: [{ ...lapse, account_ids: ['acct-h'], run_id: 'run-new' }],
    balance_drift: [],
    refused_anchors: [],
    unserved: [{ account_id: 'acct-c', account_name: null, run_id: 'run-old' }],
    attention: ['needs_auth', 'unserved'],
    last_run_at: '2026-12-20T09:00:00Z',
  }
})

describe('SyncLogsPanel attention banner', () => {
  it('lists each affected account on its own row', () => {
    render(<SyncLogsPanel />)
    const rows = screen.getAllByTestId('sync-attention-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('Cascade Point HYSA')
    expect(rows[0]).toHaveTextContent('Bank link broken')
    expect(rows[1]).toHaveTextContent('Harborstone Checking')
    expect(rows[1]).toHaveTextContent('Bank sign-in needed')
    expect(rows[1]).toHaveTextContent('Auth required — fix it at SimpleFIN')
  })

  it('opens the run that found the fault, and only that one', () => {
    render(<SyncLogsPanel />)
    const [cascade] = screen.getAllByTestId('sync-attention-row')
    fireEvent.click(within(cascade).getByRole('button', { name: /show run/i }))
    const heads = screen.getAllByRole('button', { expanded: true })
    expect(heads).toHaveLength(1)
    expect(heads[0].closest('[data-run-id]')?.getAttribute('data-run-id')).toBe('run-old')
  })

  it('draws a row for a connection whose sync failed', () => {
    state.runs = [
      run({
        id: 'run-failed',
        status: 'error',
        error: 'Bridge did not answer',
        attention: ['failed'],
      }),
    ]
    state.health = {
      ...state.health!,
      needs_auth: [],
      unserved: [],
      failed: [{ connection_id: 'conn-1', error: 'Bridge did not answer', run_id: 'run-failed' }],
      attention: ['failed'],
    }
    state.connections = [{ id: 'conn-0' }, { id: 'conn-1' }]
    render(<SyncLogsPanel />)
    const [row] = screen.getAllByTestId('sync-attention-row')
    expect(row).toHaveTextContent('Bank connection 2 · Sync failed: Bridge did not answer')
    expect(within(row).getByRole('button', { name: /show run/i })).toBeInTheDocument()
  })

  // Served as a bare sentence, the refusal's row named no account, gave no
  // cause, and had no way to open the run that refused it.
  it('names the account a refused opening balance is about, and opens its run', () => {
    const text = 'Sapphire Visa: no opening balance was written — reconcile the account'
    state.runs = [run({ id: 'run-refused', status: 'degraded', attention: ['refused_anchors'] })]
    state.health = {
      ...state.health!,
      needs_auth: [],
      unserved: [],
      refused_anchors: [
        {
          account_id: 'acct-s',
          account_name: 'Sapphire Visa',
          connection_id: 'conn-1',
          text,
          run_id: 'run-refused',
        },
      ],
      attention: ['refused_anchors'],
    }
    render(<SyncLogsPanel />)
    const [row] = screen.getAllByTestId('sync-attention-row')
    expect(row).toHaveTextContent(`Sapphire Visa · No opening balance: ${text}`)
    fireEvent.click(within(row).getByRole('button', { name: /show run/i }))
    const [head] = screen.getAllByRole('button', { expanded: true })
    expect(head.closest('[data-run-id]')?.getAttribute('data-run-id')).toBe('run-refused')
  })

  it('draws nothing when the health check is clean', () => {
    state.health = { ...state.health!, needs_auth: [], unserved: [], attention: [] }
    render(<SyncLogsPanel />)
    expect(screen.queryByTestId('sync-attention-row')).toBeNull()
  })
})

describe('SyncLogsPanel run rows', () => {
  it('says a run needs attention', () => {
    render(<SyncLogsPanel />)
    expect(screen.getAllByText('needs attention')).toHaveLength(2)
  })

  // The 90-day cap is the bridge saying it trimmed a request: it was drawn
  // with the same warning as a lapsed sign-in.
  it('draws the range cap as a note, and the lapse as a fault', () => {
    const { container } = render(<SyncLogsPanel />)
    fireEvent.click(screen.getAllByRole('button', { expanded: false })[0])
    const faults = [...container.querySelectorAll('.sync-run__fault--bank')]
    const notes = [...container.querySelectorAll('.sync-run__bank-note')]
    expect(faults.map((f) => f.textContent)).toEqual([expect.stringMatching(/Auth required/)])
    expect(notes.map((n) => n.textContent)).toEqual([expect.stringMatching(/was capped/)])
  })
})
