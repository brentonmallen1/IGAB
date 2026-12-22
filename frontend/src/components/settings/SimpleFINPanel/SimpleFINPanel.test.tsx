/**
 * The quota bars draw the limits the server serves. The panel used to write
 * "/ 12" itself — a second copy of a number the service enforces, free to
 * disagree with it the day either changes.
 *
 * And a budget's connections, one card each: each with its own quota (it
 * used to draw the first connection's numbers under every one), Remove only
 * for whoever may remove it, and the install-wide relink switch once, for
 * admins — it used to repeat under every connection, for everyone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SimpleFINPanel } from './SimpleFINPanel'
import type { SimpleFINConnection, SimpleFINRateLimitStatus } from '../../../types'

const state = vi.hoisted(() => ({
  status: {} as Record<string, SimpleFINRateLimitStatus | undefined>,
  connections: [] as Partial<SimpleFINConnection>[],
  isAdmin: false,
}))

vi.mock('../../../api/simplefin', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/simplefin')>()
  const idle = () => ({ mutate: vi.fn(), isPending: false })
  return {
    ...real,
    useSimpleFINConnections: () => ({ data: state.connections }),
    useSimpleFINRateLimitStatus: (id: string | null) => ({
      data: id ? state.status[id] : undefined,
    }),
    useUpdateSimpleFINConnection: idle,
    useDeleteSimpleFINConnection: idle,
  }
})
vi.mock('../../../api/auth', () => ({
  useCurrentUser: () => ({ data: { is_admin: state.isAdmin } }),
}))
vi.mock('../../../api/settings', () => ({
  useSettings: () => ({ data: [] }),
  useUpdateSetting: () => ({ mutate: vi.fn() }),
}))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatDateTime: (d: string) => d }),
}))
vi.mock('../../simplefin/SimpleFINSetup', () => ({
  SimpleFINSetup: () => null,
  SimpleFINConfigNotice: () => null,
}))
vi.mock('../SyncSchedule/SyncSchedule', () => ({ SyncSchedule: () => null }))

function connection(over: Partial<SimpleFINConnection> = {}): Partial<SimpleFINConnection> {
  return {
    id: 'conn-1',
    budget_id: 'b1',
    can_manage: true,
    last_sync_at: null,
    sync_enabled: true,
    sync_hours: [],
    last_sync_error: null,
    last_sync_error_at: null,
    ...over,
  }
}

function served(over: Partial<SimpleFINRateLimitStatus>): SimpleFINRateLimitStatus {
  return {
    global_used: 0,
    global_remaining: 0,
    global_limit: 0,
    account_used: 0,
    account_remaining: 0,
    account_limit: 0,
    can_sync_global: true,
    can_sync_account: true,
    resets_at: '2026-10-08T00:00:00+00:00',
    ...over,
  }
}

beforeEach(() => {
  state.connections = [connection()]
  state.status = {}
  state.isAdmin = false
})

describe('SimpleFINPanel quota', () => {
  it('reads each limit from the status response', () => {
    // Deliberately not 12: a hard-coded copy would still draw "/ 12".
    state.status['conn-1'] = served({
      global_used: 3,
      global_limit: 10,
      account_used: 2,
      account_limit: 14,
    })
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.getByText('3 / 10')).toBeInTheDocument()
    expect(screen.getByText('2 / 14')).toBeInTheDocument()
  })

  it('fills each bar against its own limit', () => {
    state.status['conn-1'] = served({
      global_used: 5,
      global_limit: 10,
      account_used: 7,
      account_limit: 14,
    })
    const { container } = render(<SimpleFINPanel budgetId="b1" />)
    const fills = [...container.querySelectorAll<HTMLElement>('.sf-usage__fill')]
    expect(fills.map((f) => f.style.transform)).toEqual(['scaleX(0.5)', 'scaleX(0.5)'])
  })

  it('draws an empty bar, not NaN, for a zero limit', () => {
    state.status['conn-1'] = served({ global_used: 0, global_limit: 0 })
    const { container } = render(<SimpleFINPanel budgetId="b1" />)
    const [global] = container.querySelectorAll<HTMLElement>('.sf-usage__fill')
    expect(global.style.transform).toBe('scaleX(0)')
  })

  it('draws each connection’s own quota, not the first one’s twice', () => {
    state.connections = [connection({ id: 'conn-1' }), connection({ id: 'conn-2' })]
    state.status['conn-1'] = served({ global_used: 1, global_limit: 10 })
    state.status['conn-2'] = served({ global_used: 4, global_limit: 10 })
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.getByText('1 / 10')).toBeInTheDocument()
    expect(screen.getByText('4 / 10')).toBeInTheDocument()
    expect(screen.getByText('Bank connection 2')).toBeInTheDocument()
  })
})

describe('SimpleFINPanel permissions', () => {
  it('offers Remove only on a connection the viewer may remove', () => {
    state.connections = [
      connection({ id: 'mine', can_manage: true }),
      connection({ id: 'janes', can_manage: false }),
    ]
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.getAllByRole('button', { name: 'Remove connection' })).toHaveLength(1)
  })

  it('lets any member connect another bank', () => {
    state.connections = [connection({ can_manage: false })]
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.getByRole('button', { name: 'Connect another bank' })).toBeInTheDocument()
  })

  it('draws the install-wide relink switch once, for an admin', () => {
    state.connections = [connection({ id: 'conn-1' }), connection({ id: 'conn-2' })]
    state.isAdmin = true
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.getAllByText(/Relink automatically/)).toHaveLength(1)
  })

  it('and not at all for anyone else, who could not save it', () => {
    render(<SimpleFINPanel budgetId="b1" />)
    expect(screen.queryByText(/Relink automatically/)).not.toBeInTheDocument()
  })
})

describe('SimpleFINPanel last error', () => {
  // The server joins one line per lapsed bank; drawn as one run of text, a
  // reader could not tell where Harborstone ended and Sapphire Visa began.
  it('draws each bank on its own line', () => {
    state.connections = [
      connection({
        last_sync_error:
          'Harborstone: Auth required\nSapphire Visa: We are upgrading this connection',
      }),
    ]
    const { container } = render(<SimpleFINPanel budgetId="b1" />)
    const lines = [...container.querySelectorAll('.sf-error__msg')].map((l) => l.textContent)
    expect(lines).toEqual([
      'Harborstone: Auth required',
      'Sapphire Visa: We are upgrading this connection',
    ])
  })
})
