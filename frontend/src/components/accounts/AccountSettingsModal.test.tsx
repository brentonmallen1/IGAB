/**
 * An existing Other Asset can be re-marked as a savings vehicle from its own
 * settings. The New Account form was the only place the toggle was tested, and
 * an account created before the flag existed — a brokerage imported as Other
 * Asset — can only be corrected here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AccountSettingsModal } from './AccountSettingsModal'
import { BUDGET_START_NOTE } from './budgetStartNote'
import { useAppStore } from '../../stores/appStore'
import type { Account } from '../../types'

const updateMutate = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve({})))
const account = vi.hoisted(() => ({
  current: {} as Partial<Account>,
}))
const sf = vi.hoisted(() => ({
  connections: [] as { id: string; can_manage: boolean }[],
  remote: { data: [] as unknown[], isFetching: false, error: null as unknown },
  /** The connection the picker listed accounts from, as last asked. */
  listedFrom: undefined as string | null | undefined,
  link: vi.fn((_: unknown) => Promise.resolve()),
}))

vi.mock('../../api/accounts', () => ({
  useAccounts: () => ({ data: [account.current] }),
  useUpdateAccount: () => ({ mutateAsync: updateMutate, isPending: false }),
}))
vi.mock('../../api/simplefin', () => {
  const idle = () => ({ mutateAsync: vi.fn(), isPending: false })
  return {
    useSimpleFINConnections: () => ({ data: sf.connections }),
    connectionLabel: (i: number) => `Bank connection ${i + 1}`,
    useSimpleFINRemoteAccounts: (id: string | null) => {
      sf.listedFrom = id
      return sf.remote
    },
    useSimpleFINConfig: () => ({ data: undefined }),
    useLinkSimpleFINAccount: () => ({ mutateAsync: sf.link, isPending: false }),
    useUnlinkSimpleFINAccount: idle,
    useRefetchSimpleFINAccount: idle,
    useUpdateAccountSimpleFINSettings: idle,
    formatSyncSummary: () => '',
  }
})
// The modal asks whether this account's bank link still resolves, so it can
// offer a one-click relink. Nothing is broken in these fixtures.
vi.mock('../../api/syncLogs', () => ({
  useSyncHealth: () => ({
    data: {
      failed: [],
      orphaned_links: [],
      needs_auth: [],
      balance_drift: [],
      unserved: [],
      last_run_at: null,
    },
  }),
}))
// No registry yet: the form falls back to the built-in mirror.
// The card endings list has tests of its own (CardEndingsSection.test.tsx).
vi.mock('../../api/cardEndings', () => ({
  useCardEndings: () => ({ data: [] }),
  useCreateCardEnding: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCardEnding: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteCardEnding: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../api/accountTypes', () => ({
  useAccountTypes: () => ({ data: undefined }),
}))

const toggle = () => screen.queryByLabelText('Counts as savings') as HTMLInputElement | null

beforeEach(async () => {
  // Every test opens the Dialog; drain the deferred history.back() of the last.
  await new Promise((r) => setTimeout(r, 0))
  await new Promise((r) => setTimeout(r, 0))
  window.history.replaceState(null, '')
  updateMutate.mockClear()
  sf.connections = []
  sf.remote = { data: [], isFetching: false, error: null }
  sf.listedFrom = undefined
  sf.link.mockClear()
  useAppStore.setState({ currentBudgetId: 'b1' })
  account.current = {
    id: 'car',
    name: 'Second Car',
    account_type: 'other_asset',
    classification: 'asset',
    on_budget: false,
    counts_as_savings: false,
    counts_toward_emergency_fund: false,
    is_closed: false,
    note: null,
    budget_start_date: null,
  }
})

describe('AccountSettingsModal counts-as-savings toggle', () => {
  it('shows an Other Asset its stored choice', () => {
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    expect(toggle()).not.toBeChecked()
  })

  it('saves an Other Asset re-marked as savings', async () => {
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(toggle()!)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'car', account_type: 'other_asset', counts_as_savings: true })
    )
  })

  it('is not offered once the account is on budget', () => {
    account.current = { ...account.current, on_budget: true }
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    expect(toggle()).toBeNull()
  })
})

describe('AccountSettingsModal emergency-fund mark', () => {
  const mark = () =>
    screen.queryByRole('checkbox', { name: 'Counts toward emergency fund' }) as HTMLInputElement

  beforeEach(() => {
    account.current = {
      ...account.current,
      id: 'reserve',
      name: 'Harborstone Reserve',
      account_type: 'savings',
      counts_as_savings: true,
      counts_toward_emergency_fund: true,
    }
  })

  it('shows the stored mark and saves it', async () => {
    render(<AccountSettingsModal accountId="reserve" onClose={vi.fn()} />)
    expect(mark()).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'reserve', counts_toward_emergency_fund: true })
    )
  })

  it('clears it when Counts as savings is turned off', async () => {
    render(<AccountSettingsModal accountId="reserve" onClose={vi.fn()} />)
    await userEvent.click(toggle()!)
    expect(mark()).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ counts_as_savings: false, counts_toward_emergency_fund: false })
    )
  })
})

/**
 * The account-numbers editor sits inside the settings form. It used to be a
 * <form> of its own: the parser drops a nested form, so its Enter and its
 * "Save numbers" submitted the settings form — name, type, note and all.
 */
describe('AccountSettingsModal account numbers', () => {
  const openEditor = async () => {
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add routing / account number…' }))
  }
  // The settings save carries the name; the numbers save carries only numbers.
  const settingsSaves = () =>
    updateMutate.mock.calls.filter(([arg]) => 'name' in (arg as object)).length
  const numberSaves = () =>
    updateMutate.mock.calls.filter(([arg]) => 'account_number' in (arg as object))

  it('renders no form inside another form', async () => {
    await openEditor()
    expect(document.querySelectorAll('form form')).toHaveLength(0)
    expect(document.querySelectorAll('form')).toHaveLength(1)
  })

  it('saves the numbers without submitting the settings', async () => {
    await openEditor()
    await userEvent.type(screen.getByLabelText('Account number'), '12345678')
    await userEvent.click(screen.getByRole('button', { name: 'Save numbers' }))
    expect(numberSaves()).toEqual([
      [{ id: 'car', account_number: '12345678', routing_number: null }],
    ])
    expect(settingsSaves()).toBe(0)
  })

  it('saves the numbers on Enter without submitting the settings', async () => {
    await openEditor()
    await userEvent.type(screen.getByLabelText('Routing number'), '123456789{Enter}')
    expect(numberSaves()).toHaveLength(1)
    expect(settingsSaves()).toBe(0)
  })

  it('saves the settings without saving the half-typed numbers', async () => {
    await openEditor()
    await userEvent.type(screen.getByLabelText('Account number'), '12345678')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(settingsSaves()).toBe(1)
    expect(numberSaves()).toHaveLength(0)
  })
})

describe('AccountSettingsModal budget start', () => {
  it('says what the date does, in the words the account page’s pill uses', () => {
    // A card linked with history: the date keeps those rows out of the
    // reports too, and the hint and the pill had each said only half of it.
    account.current = {
      ...account.current,
      id: 'visa',
      name: 'Sapphire Visa',
      account_type: 'credit_card',
      classification: 'liability',
      on_budget: true,
      budget_start_date: '2026-06-15',
    }
    render(<AccountSettingsModal accountId="visa" onClose={vi.fn()} />)
    expect(screen.getByText(BUDGET_START_NOTE)).toBeInTheDocument()
    expect(BUDGET_START_NOTE).toContain('nor as income or spending in reports')
  })
})

/**
 * Listing the bank's accounts is a request to the bridge on the day's
 * all-accounts quota. Refused, the picker used to sit empty with no reason
 * given; the server's message says the quota is spent and when it resets.
 */
describe('AccountSettingsModal link picker', () => {
  beforeEach(() => {
    sf.connections = [{ id: 'conn-1', can_manage: true }]
  })

  it("shows the server's message when the listing is refused", async () => {
    const detail =
      'Daily global sync limit of 12 requests reached. Resets at midnight UTC. ' +
      "Listing the bank's accounts uses the same daily quota as Sync All."
    sf.remote = {
      data: [],
      isFetching: false,
      error: { response: { status: 429, data: { detail } } },
    }
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Link account…' }))
    expect(screen.getByText(detail)).toBeInTheDocument()
  })

  it('says nothing went wrong when nothing did', async () => {
    sf.remote = {
      data: [{ id: 'ACT-sapphire', name: 'Sapphire Visa' }],
      isFetching: false,
      error: null,
    }
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Link account…' }))
    expect(screen.getByRole('option', { name: 'Sapphire Visa' })).toBeInTheDocument()
    expect(document.querySelector('.acct-modal__sf-error')).toBeNull()
  })

  it('links to the connection whose accounts it listed', async () => {
    sf.remote = {
      data: [{ id: 'ACT-sapphire', name: 'Sapphire Visa' }],
      isFetching: false,
      error: null,
    }
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Link account…' }))
    await userEvent.selectOptions(screen.getByLabelText('Bank account'), 'ACT-sapphire')
    expect(sf.link).toHaveBeenCalledWith({
      id: 'ACT-sapphire',
      name: 'Sapphire Visa',
      connectionId: 'conn-1',
    })
  })
})

/**
 * Listing a bank's accounts shows every one it offers, including ones never
 * brought into this budget — so it is for whoever connected the bank, or a
 * budget owner. The picker used to list the budget's FIRST connection's,
 * whoever was asking.
 */
describe('AccountSettingsModal link picker, two members', () => {
  it('lists from a connection the viewer may manage, not the first one', async () => {
    sf.connections = [
      { id: 'janes', can_manage: false },
      { id: 'sams', can_manage: true },
    ]
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    expect(sf.listedFrom).toBe('sams')
  })

  it('with two to choose from, asks which bank', async () => {
    sf.connections = [
      { id: 'first', can_manage: true },
      { id: 'second', can_manage: true },
    ]
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Link account…' }))
    await userEvent.selectOptions(screen.getByLabelText('Bank connection'), 'second')
    expect(sf.listedFrom).toBe('second')
  })

  it('says who can link when the viewer may not', () => {
    sf.connections = [{ id: 'janes', can_manage: false }]
    render(<AccountSettingsModal accountId="car" onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Link account…' })).not.toBeInTheDocument()
    expect(screen.getByText(/Only the person who connected the bank/)).toBeInTheDocument()
    expect(sf.listedFrom).toBeNull()
  })
})
