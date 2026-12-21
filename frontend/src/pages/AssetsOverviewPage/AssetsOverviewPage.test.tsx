/**
 * A brokerage behind a lapsed bank sign-in had nowhere on the Assets page to
 * say so: the page listed only valued assets, so the account and its cloud
 * were absent. Linked asset accounts now draw the same cloud as Accounts and
 * Liabilities.
 */
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '../../types'
import type { SyncFault } from '../../utils/syncFaults'
import { AssetsOverviewPage } from './AssetsOverviewPage'

const state = vi.hoisted(() => ({
  accounts: [] as Partial<Account>[],
  faults: new Map<string, SyncFault>(),
}))

vi.mock('../../api/assets', () => ({
  useAssets: () => ({
    data: [
      {
        id: 'asset-1',
        name: 'Harborstone house',
        asset_type: 'property',
        current_value: 300000,
        value_as_of: '2026-12-01',
        valued_online: false,
      },
    ],
    isLoading: false,
  }),
}))
vi.mock('../../api/liabilities', () => ({ useLiabilities: () => ({ data: [] }) }))
vi.mock('../../api/accounts', () => ({ useAccounts: () => ({ data: state.accounts }) }))
vi.mock('../../hooks/useSyncFaults', () => ({ useSyncFaults: () => state.faults }))
vi.mock('../../stores/appStore', () => ({
  useAppStore: (pick: (s: { currentBudgetId: string }) => unknown) =>
    pick({ currentBudgetId: 'b1' }),
}))
vi.mock('../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatMoney: (n: number) => `$${n}`, formatDate: (d: string) => d }),
}))
vi.mock('../../components/assets/AddAssetFlow', () => ({ AddAssetFlow: () => null }))

const brokerage: Partial<Account> = {
  id: 'acct-b',
  name: 'Cascade Point Brokerage',
  on_budget: false,
  classification: 'asset',
  balance: 20000,
  simplefin_account_id: 'ACT-b',
  simplefin_sync_enabled: true,
  last_simplefin_sync_at: new Date().toISOString(),
}

const page = () =>
  render(
    <MemoryRouter>
      <AssetsOverviewPage />
    </MemoryRouter>
  )

beforeEach(() => {
  state.accounts = [brokerage]
  state.faults = new Map()
})

describe('AssetsOverviewPage', () => {
  it('draws the key on a linked asset account behind a lapsed sign-in', () => {
    state.faults = new Map([
      ['acct-b', { kind: 'auth', text: 'Auth required — fix it at SimpleFIN' }],
    ])
    const { container } = page()
    expect(screen.getByText('Cascade Point Brokerage')).toBeInTheDocument()
    expect(container.querySelector('.sync-status-icon--auth .lucide-key-round')).not.toBeNull()
    expect(
      screen.getByRole('img', { name: 'Auth required — fix it at SimpleFIN' })
    ).toBeInTheDocument()
  })

  it('totals what it lists, as the sidebar does', () => {
    page()
    expect(screen.getByText(/\$320000 across 2 assets/)).toBeInTheDocument()
  })

  it('leaves on-budget and liability accounts to their own pages', () => {
    state.accounts = [
      brokerage,
      { ...brokerage, id: 'acct-c', name: 'Harborstone Checking', on_budget: true },
      { ...brokerage, id: 'acct-l', name: 'Sapphire Visa', classification: 'liability' },
    ]
    page()
    expect(screen.queryByText('Harborstone Checking')).toBeNull()
    expect(screen.queryByText('Sapphire Visa')).toBeNull()
  })
})
