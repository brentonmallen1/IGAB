/**
 * The payees list as a person uses it: put it in order, pick out what is not
 * used, and delete — one row or many — without losing a selection built for
 * something else. The rules themselves are in payeeUsage.test.ts; these are
 * that the page applies them.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { PAYEES, bulkDelete, confirm, notify } = vi.hoisted(() => {
  const payee = (id: string, name: string, over: Record<string, unknown> = {}) => ({
    id,
    name,
    transaction_count: 0,
    scheduled_count: 0,
    last_used: null,
    mapping_samples: [],
    match_pattern: null,
    transfer_account_id: null,
    ...over,
  })
  return {
    PAYEES: [
      payee('p-market', 'Cascade Market', { transaction_count: 12, last_used: '2026-11-20' }),
      payee('p-cafe', 'Nordwind Cafe', { transaction_count: 3, last_used: '2026-06-02' }),
      payee('p-old', 'Alder Hardware'),
      payee('p-typo', 'Zeta Typo'),
      // Never used, but a schedule points at it: not "unused".
      payee('p-rent', 'Harborstone Rent', { scheduled_count: 1 }),
      // A transfer payee is not listed at all.
      payee('p-xfer', 'Transfer: Cascade Point HYSA', { transfer_account_id: 'a1' }),
    ],
    bulkDelete: vi.fn(),
    confirm: vi.fn(),
    notify: vi.fn(),
  }
})

vi.mock('../../api/payees', () => ({
  usePayees: () => ({ data: PAYEES, isLoading: false }),
  useUpdatePayee: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useBulkDeletePayees: () => ({ mutateAsync: bulkDelete, isPending: false }),
  useMergePayee: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useFetchPayeeDuplicates: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('../../api/transactions', () => ({ usePayeeTransactions: () => ({ data: undefined }) }))
vi.mock('../../api/ai', () => ({ useAIStatus: () => ({ data: undefined }) }))
vi.mock('../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatDate: (d: string) => d, formatMoney: (a: string) => a }),
}))
vi.mock('../../components/payees/PatternSuggest/usePatternSuggestion', () => ({
  usePatternSuggestion: () => ({ candidates: [], loading: false, error: null, suggest: vi.fn() }),
}))
vi.mock('../../components/payees/PayeeMergeModal/PayeeMergeModal', () => ({
  PayeeMergeModal: () => null,
}))
vi.mock('../../utils/toastUndo', () => ({ useUndoToast: () => notify }))
vi.mock('../../stores/confirmStore', () => ({ confirmAsync: confirm }))

import { useAppStore } from '../../stores/appStore'
import { useUIStore } from '../../stores/uiStore'
import { PayeesPage } from './PayeesPage'

function page() {
  return render(
    <MemoryRouter>
      <PayeesPage />
    </MemoryRouter>
  )
}

const names = () =>
  [...document.querySelectorAll('.payees-table__row .payees-table__name')].map(
    (el) => el.textContent
  )
const selected = () => [...useUIStore.getState().selectedPayeeIds].sort()
const header = (name: string) => screen.getByRole('columnheader', { name })
const row = (name: string) =>
  screen.getByLabelText(`Select ${name}`).closest('.payees-table__row') as HTMLElement

beforeEach(() => {
  useAppStore.setState({ currentBudgetId: 'b1' })
  useUIStore.getState().clearPayeeSelection()
  bulkDelete.mockReset()
  confirm.mockReset().mockResolvedValue(true)
  notify.mockReset()
})

describe('PayeesPage: putting the list in order', () => {
  it('starts by name and leaves transfer payees out', () => {
    page()
    expect(names()).toEqual([
      'Alder Hardware',
      'Cascade Market',
      'Harborstone Rent',
      'Nordwind Cafe',
      'Zeta Typo',
    ])
    expect(header('Name')).toHaveAttribute('aria-sort', 'ascending')
  })

  it('sorts by how much each is used, fewest first, then the other way', () => {
    page()
    fireEvent.click(header('Transactions'))
    // The zeroes lead, in name order among themselves.
    expect(names()).toEqual([
      'Alder Hardware',
      'Harborstone Rent',
      'Zeta Typo',
      'Nordwind Cafe',
      'Cascade Market',
    ])
    expect(header('Transactions')).toHaveAttribute('aria-sort', 'ascending')

    fireEvent.click(header('Transactions'))
    expect(names()[0]).toBe('Cascade Market')
    expect(header('Transactions')).toHaveAttribute('aria-sort', 'descending')
    expect(header('Name')).not.toHaveAttribute('aria-sort')
  })

  it('sorts by when each was last used, never-used first', () => {
    page()
    fireEvent.click(header('Last used'))
    expect(names().slice(-2)).toEqual(['Nordwind Cafe', 'Cascade Market'])
    expect(within(row('Alder Hardware')).getByText('Never')).toBeInTheDocument()
    expect(within(row('Cascade Market')).getByText('2026-11-20')).toBeInTheDocument()
  })

  it('sorts from the keyboard', () => {
    page()
    fireEvent.keyDown(header('Transactions'), { key: 'Enter' })
    expect(header('Transactions')).toHaveAttribute('aria-sort', 'ascending')
  })
})

describe('PayeesPage: clearing out the unused', () => {
  it('selects exactly the payees nothing uses', () => {
    page()
    // Not the one a schedule points at, and not the transfer payee.
    fireEvent.click(screen.getByRole('button', { name: 'Select unused (2)' }))
    expect(selected()).toEqual(['p-old', 'p-typo'])
    expect(screen.getByText('2 payees selected')).toBeInTheDocument()
  })

  it('counts the unused among everything, not among what a search shows', () => {
    page()
    fireEvent.change(screen.getByPlaceholderText('Search…'), { target: { value: 'cascade' } })
    expect(names()).toEqual(['Cascade Market'])
    expect(screen.getByRole('button', { name: 'Select unused (2)' })).toBeInTheDocument()
  })

  it('deletes the selection as one undoable step, after saying what it costs', async () => {
    bulkDelete.mockResolvedValue({ updated: ['p-old', 'p-typo'], failed: [], batch_id: 'batch-1' })
    page()
    fireEvent.click(screen.getByRole('button', { name: 'Select unused (2)' }))
    fireEvent.click(screen.getByTitle('Delete 2 payees'))

    await waitFor(() => expect(bulkDelete).toHaveBeenCalledWith(['p-old', 'p-typo']))
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete 2 payees?', message: 'Nothing uses them.' })
    )
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith('Deleted 2 payees', { batch: 'batch-1' })
    )
    expect(selected()).toEqual([])
  })

  it('deletes nothing when the confirmation is declined', async () => {
    confirm.mockResolvedValue(false)
    page()
    fireEvent.click(screen.getByRole('button', { name: 'Select unused (2)' }))
    fireEvent.click(screen.getByTitle('Delete 2 payees'))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(bulkDelete).not.toHaveBeenCalled()
    expect(selected()).toEqual(['p-old', 'p-typo'])
  })
})

describe("PayeesPage: a row's own Delete", () => {
  it('says what a used payee leaves behind', async () => {
    bulkDelete.mockResolvedValue({ updated: ['p-cafe'], failed: [], batch_id: 'batch-2' })
    page()
    fireEvent.click(within(row('Nordwind Cafe')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(bulkDelete).toHaveBeenCalledWith(['p-cafe']))
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete payee "Nordwind Cafe"?',
        message: '3 transactions will have no payee.',
      })
    )
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith('Deleted Nordwind Cafe', { batch: 'batch-2' })
    )
  })

  it('says "it" of one payee nothing uses', async () => {
    bulkDelete.mockResolvedValue({ updated: ['p-old'], failed: [], batch_id: 'b' })
    page()
    fireEvent.click(within(row('Alder Hardware')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(bulkDelete).toHaveBeenCalled())
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'Nothing uses it.' }))
  })

  it('leaves a selection built for something else alone', async () => {
    // Two picked for a merge; then a third row is deleted by its own button.
    // That used to empty the selection.
    bulkDelete.mockResolvedValue({ updated: ['p-typo'], failed: [], batch_id: 'b' })
    page()
    fireEvent.click(screen.getByLabelText('Select Cascade Market'))
    fireEvent.click(screen.getByLabelText('Select Nordwind Cafe'))
    fireEvent.click(within(row('Zeta Typo')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    expect(selected()).toEqual(['p-cafe', 'p-market'])
  })

  it('keeps selected whatever the server refused to delete', async () => {
    bulkDelete.mockResolvedValue({
      updated: ['p-old'],
      failed: [{ id: 'p-typo', reason: 'in use' }],
      batch_id: 'b',
    })
    page()
    fireEvent.click(screen.getByRole('button', { name: 'Select unused (2)' }))
    fireEvent.click(screen.getByTitle('Delete 2 payees'))
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Deleted 1 payee', { batch: 'b' }))
    expect(selected()).toEqual(['p-typo'])
  })
})
