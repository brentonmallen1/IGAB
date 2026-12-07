/**
 * The register's "show split lines" toggle, end to end through the table:
 * off asks the server for nothing, on asks once for every split on the page
 * and draws the lines under their row, and an open split editor replaces its
 * row's lines rather than stacking under them.
 *
 * The running-balance toggle rides on the same harness: the order it asks
 * for, the column it draws, and the order the rows are drawn in. So do the
 * split chevron's open/close toggle, select-all's three steps, click-away
 * deselect, and the duplicate bar's Dismiss.
 *
 * The network is the mocked `apiClient`, and `useSplitLinesFor` is the real
 * hook — "no request" is asserted on the wire, not on a stubbed hook.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTransaction } from '../../../test-utils/factories'
import type { Transaction } from '../../../types'

const h = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  rows: [] as unknown[],
  running: {} as Record<string, number>,
  ledgerAsked: [] as boolean[],
  matches: [] as unknown[],
  reject: { mutate: () => {}, isPending: false, variables: undefined as string | undefined },
}))

vi.mock('../../../api/client', () => ({
  apiClient: { get: h.get, post: h.post },
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

// Every row in hand at once: jsdom has no layout, so the real virtualizer
// would draw no rows at all.
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, i) => ({ index: i, start: i * 34 })),
    getTotalSize: () => count * 34,
    measureElement: () => {},
    scrollToIndex: () => {},
  }),
}))

vi.mock('../../../api/transactions', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../api/transactions')>()
  const idle = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
  const page = () => ({
    data: {
      pages: [
        { transactions: h.rows, running_balances: h.running, total_count: 0, total_amount: 0 },
      ],
    },
    dataUpdatedAt: 1,
    isLoading: false,
    isFetching: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    fetchNextPage: vi.fn(),
  })
  return {
    ...real,
    useInfiniteRegister: (
      _budgetId: string,
      _accountId: string | null,
      _filters: unknown,
      opts?: { ledger?: boolean }
    ) => {
      h.ledgerAsked.push(!!opts?.ledger)
      return page()
    },
    usePayees: () => ({ data: [] }),
    useBulkUpdateCleared: idle,
    useBulkCategorize: idle,
    useBulkDeleteTransactions: idle,
    useCreateTransaction: idle,
    useBulkApprove: idle,
    useMergeTransactions: idle,
    usePendingReviewCountForAccount: () => ({ data: { total: 0 } }),
    usePendingReviewCount: () => ({ data: { total: 0 } }),
  }
})
vi.mock('../../../api/payees', () => ({
  usePayees: () => ({ data: [] }),
  useCreatePayee: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../../../api/attachments', () => ({
  useCheckAttachments: () => ({ data: {} }),
  confirmDeleteTransaction: vi.fn(),
}))
vi.mock('../../../api/aiJobs', () => ({ useAIJobForTransaction: () => ({ data: null }) }))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({
    data: [
      { id: 'cat-groceries', name: 'Groceries', category_group_id: 'g1' },
      { id: 'cat-household', name: 'Household', category_group_id: 'g1' },
    ],
  }),
  useCategoryGroups: () => ({ data: [] }),
  useCreateCategory: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../../../api/accounts', () => ({
  useAccounts: () => ({
    data: [{ id: 'acc-1', name: 'Checking', on_budget: true, is_closed: false }],
  }),
}))
vi.mock('../../../api/scheduledTransactions', () => ({
  useScheduledTransactionsByAccount: () => ({ data: [] }),
  useScheduledTransactions: () => ({ data: [] }),
  useEnterScheduledTransaction: () => ({ mutate: vi.fn(), isPending: false }),
  useSkipScheduledTransaction: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../../api/simplefin', () => ({
  usePendingMatchesForRegister: () => ({ data: h.matches }),
  useRejectMatch: () => h.reject,
}))
vi.mock('../TransactionRow/RowAttachmentButton', () => ({ RowAttachmentButton: () => null }))
vi.mock('../../simplefin/BankRecordIcon', () => ({ BankRecordIcon: () => null }))

import { TransactionTable } from './TransactionTable'
import { useSplitLinesFor } from '../../../api/transactions'
import { useUIStore } from '../../../stores/uiStore'
import { useAppStore } from '../../../stores/appStore'
import { useTransactionEditStore } from '../../../stores/transactionEditStore'

const split = makeTransaction({
  id: 'split-1',
  account_id: 'acc-1',
  amount: -100,
  is_split: true,
  cleared: 'cleared',
})
const plain = makeTransaction({
  id: 'plain-1',
  account_id: 'acc-1',
  amount: -12,
  category_id: 'cat-groceries',
  cleared: 'cleared',
})
const lines: Transaction[] = [
  makeTransaction({
    id: 'line-1',
    amount: -60,
    category_id: 'cat-groceries',
    memo: 'weekly shop',
    parent_transaction_id: 'split-1',
  }),
  makeTransaction({
    id: 'line-2',
    amount: -40,
    category_id: 'cat-household',
    parent_transaction_id: 'split-1',
  }),
]

/** Mounted inside a `#root`, as the app is: click-away deselect judges a
 *  press by whether it landed inside the app root. */
function renderTable() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TransactionTable accountId="acc-1" budgetId="budget-1" />
      </MemoryRouter>
    </QueryClientProvider>,
    { container: root }
  )
}

const splitLineCalls = () =>
  h.post.mock.calls.filter(([url]) => String(url).endsWith('/transactions/split-lines'))

beforeEach(() => {
  h.rows = [split, plain]
  h.running = {}
  h.ledgerAsked = []
  h.matches = []
  h.reject = { mutate: () => {}, isPending: false, variables: undefined }
  h.post.mockReset()
  h.get.mockReset()
  h.post.mockImplementation(async (url: string) =>
    String(url).endsWith('/transactions/split-lines')
      ? { data: { 'split-1': lines } }
      : { data: {} }
  )
  // The inline split editor reads one split's lines.
  h.get.mockImplementation(async (url: string) => ({
    data: String(url) === '/transactions/split-1/splits' ? lines : [],
  }))
  useAppStore.setState({ currentBudgetId: 'budget-1' })
  useUIStore.setState({ showSplitLines: false, showRunningBalance: false })
  useTransactionEditStore.getState().stopSplitEditing()
})

afterEach(() => {
  useUIStore.setState({ showSplitLines: false, showRunningBalance: false })
  useUIStore.getState().clearTransactionSelection()
  useTransactionEditStore.getState().stopSplitEditing()
  document.getElementById('root')?.remove()
})

describe('register split lines', () => {
  it('asks for nothing and draws no lines while the toggle is off', async () => {
    renderTable()
    expect(await screen.findByText('Split Transaction')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show split lines' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    expect(splitLineCalls()).toHaveLength(0)
    expect(screen.queryByRole('group', { name: 'Split lines' })).not.toBeInTheDocument()
  })

  it('asks once for the splits on the page and draws their lines under the row', async () => {
    renderTable()
    act(() => {
      screen.getByRole('button', { name: 'Show split lines' }).click()
    })
    expect(useUIStore.getState().showSplitLines).toBe(true)

    const group = await screen.findByRole('group', { name: 'Split lines' })
    expect(within(group).getByText('Groceries')).toBeInTheDocument()
    expect(within(group).getByText('Household')).toBeInTheDocument()
    expect(within(group).getByText('weekly shop')).toBeInTheDocument()

    // One request, naming only the split parents — never the plain row.
    expect(splitLineCalls()).toHaveLength(1)
    expect(splitLineCalls()[0]).toEqual([
      '/budget-1/transactions/split-lines',
      { parent_ids: ['split-1'] },
    ])

    // Drawn under its own row, not somewhere else in the register.
    const parentRow = document.querySelector('[data-txn-id="split-1"]')!
    expect(parentRow.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const plainRow = document.querySelector('[data-txn-id="plain-1"]')!
    expect(plainRow.parentElement?.querySelector('.split-lines')).toBeNull()
  })

  it('asks nothing when the page holds no split', async () => {
    h.rows = [plain]
    useUIStore.setState({ showSplitLines: true })
    renderTable()
    expect(await screen.findByText('Groceries')).toBeInTheDocument()
    expect(splitLineCalls()).toHaveLength(0)
  })

  it("hides a split's lines while its editor is open, and draws them again once it closes", async () => {
    useUIStore.setState({ showSplitLines: true })
    renderTable()
    await screen.findByRole('group', { name: 'Split lines' })

    act(() => {
      useTransactionEditStore.getState().startSplitEditing('split-1', -100, true)
    })
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Split lines' })).not.toBeInTheDocument()
    )
    expect(screen.getByRole('button', { name: 'Cancel split' })).toBeInTheDocument()

    act(() => {
      useTransactionEditStore.getState().stopSplitEditing()
    })
    expect(await screen.findByRole('group', { name: 'Split lines' })).toBeInTheDocument()
  })

  it('opens the split editor when a line is clicked', async () => {
    useUIStore.setState({ showSplitLines: true })
    renderTable()
    const group = await screen.findByRole('group', { name: 'Split lines' })
    act(() => {
      within(group).getByText('Household').click()
    })
    expect(useTransactionEditStore.getState().splitEditing?.transactionId).toBe('split-1')
  })
})

describe('useSplitLinesFor', () => {
  function wrapper({ children }: { children: ReactNode }) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  }
  const settle = () => new Promise((r) => setTimeout(r, 20))

  it('keeps one key whatever order the page lists its splits in', async () => {
    const { rerender } = renderHook(
      ({ ids }: { ids: string[] }) => useSplitLinesFor('budget-1', ids, true, 1),
      { wrapper, initialProps: { ids: ['split-b', 'split-a'] } }
    )
    await waitFor(() => expect(splitLineCalls()).toHaveLength(1))
    expect(splitLineCalls()[0][1]).toEqual({ parent_ids: ['split-a', 'split-b'] })
    // A re-sorted register is the same question; it must not ask again.
    rerender({ ids: ['split-a', 'split-b'] })
    await settle()
    expect(splitLineCalls()).toHaveLength(1)
  })

  it('asks again whenever the register rows it hangs under are refetched', async () => {
    // Every refresh path — a split save, an edit, a delete, undo, a sync —
    // refetches the register. The lines follow it, rather than each of those
    // paths having to list them.
    const { rerender } = renderHook(
      ({ at }: { at: number }) => useSplitLinesFor('budget-1', ['split-1'], true, at),
      { wrapper, initialProps: { at: 1 } }
    )
    await waitFor(() => expect(splitLineCalls()).toHaveLength(1))
    rerender({ at: 2 })
    await waitFor(() => expect(splitLineCalls()).toHaveLength(2))
  })

  it('asks nothing while switched off', async () => {
    renderHook(() => useSplitLinesFor('budget-1', ['split-1'], false, 1), { wrapper })
    await settle()
    expect(splitLineCalls()).toHaveLength(0)
  })
})

describe('register running balance', () => {
  // A cleared row last week, an uncleared one yesterday: the state ladder puts
  // the uncleared row first, the ledger puts the newer one first.
  const lastWeek = makeTransaction({
    id: 'last-week',
    account_id: 'acc-1',
    amount: -30,
    category_id: 'cat-groceries',
    cleared: 'uncleared',
    date: '2026-08-03',
  })
  const yesterday = makeTransaction({
    id: 'yesterday',
    account_id: 'acc-1',
    amount: -12,
    category_id: 'cat-groceries',
    cleared: 'cleared',
    date: '2026-08-09',
  })
  const drawnOrder = () =>
    Array.from(document.querySelectorAll('[data-txn-id]')).map((el) =>
      el.getAttribute('data-txn-id')
    )

  beforeEach(() => {
    h.rows = [lastWeek, yesterday]
    h.running = { 'last-week': 470, yesterday: 458 }
  })

  it('leaves the register in its state order, with no column, while off', async () => {
    renderTable()
    await screen.findAllByText('Groceries')
    expect(h.ledgerAsked.every((asked) => !asked)).toBe(true)
    expect(screen.queryByText('Balance')).not.toBeInTheDocument()
    expect(document.querySelector('.transaction-table--running')).toBeNull()
    expect(drawnOrder()).toEqual(['last-week', 'yesterday'])
  })

  it('asks for the ledger and draws each row with the balance it left', async () => {
    useUIStore.setState({ showRunningBalance: true })
    renderTable()
    await screen.findAllByText('Groceries')
    expect(h.ledgerAsked.at(-1)).toBe(true)
    expect(screen.getByText('Balance')).toBeInTheDocument()
    expect(drawnOrder()).toEqual(['yesterday', 'last-week'])
    const figures = Array.from(document.querySelectorAll('.transaction-row .txn-col--balance')).map(
      (el) => el.textContent
    )
    expect(figures).toHaveLength(2)
    expect(figures[0]).toContain('458')
    expect(figures[1]).toContain('470')
  })

  it('hides the column under a sort it cannot follow', async () => {
    useUIStore.setState({ showRunningBalance: true })
    renderTable()
    await screen.findAllByText('Groceries')
    act(() => {
      screen.getByRole('button', { name: 'Payee' }).click()
    })
    expect(screen.queryByText('Balance')).not.toBeInTheDocument()
    expect(document.querySelector('.txn-col--balance')).toBeNull()
  })
})

describe('register split chevron', () => {
  const chevron = () => document.querySelector('[data-txn-id="split-1"] .txn-col--category')!
  const editing = () => useTransactionEditStore.getState().splitEditing

  it('a second click closes the editor instead of sticking on "Loading lines…"', async () => {
    renderTable()
    await screen.findByText('Split Transaction')

    act(() => (chevron() as HTMLElement).click())
    expect(editing()?.transactionId).toBe('split-1')
    // The lines arrive and seed the editor.
    await waitFor(() => expect(screen.getAllByPlaceholderText('0.00')).toHaveLength(2))

    act(() => (chevron() as HTMLElement).click())
    expect(editing()).toBeNull()
    expect(screen.queryByText('Loading lines…')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel split' })).not.toBeInTheDocument()
  })

  it('reopens with its lines, from the same cached fetch', async () => {
    renderTable()
    await screen.findByText('Split Transaction')
    act(() => (chevron() as HTMLElement).click())
    await waitFor(() => expect(screen.getAllByPlaceholderText('0.00')).toHaveLength(2))
    act(() => (chevron() as HTMLElement).click())
    act(() => (chevron() as HTMLElement).click())

    await waitFor(() => expect(screen.getAllByPlaceholderText('0.00')).toHaveLength(2))
    expect(screen.queryByText('Loading lines…')).not.toBeInTheDocument()
  })

  it('a second start on the row already open keeps the draft in hand', async () => {
    renderTable()
    await screen.findByText('Split Transaction')
    act(() => (chevron() as HTMLElement).click())
    await waitFor(() => expect(editing()?.loaded).toBe(true))
    const draft = editing()

    act(() => useTransactionEditStore.getState().startSplitEditing('split-1', -100, true))
    expect(editing()).toBe(draft)
  })
})

describe('register select all', () => {
  const locked = makeTransaction({
    id: 'locked-1',
    account_id: 'acc-1',
    amount: -25,
    category_id: 'cat-groceries',
    cleared: 'reconciled',
  })
  const selected = () => [...useUIStore.getState().selectedTransactionIds].sort()
  const header = () => screen.getByRole('checkbox', { name: 'Select all transactions' })

  beforeEach(() => {
    h.rows = [plain, locked]
  })

  it('reconciled rows are locked, so the first click leaves them out', async () => {
    renderTable()
    await screen.findAllByText('Groceries')

    act(() => header().click())
    expect(selected()).toEqual(['plain-1'])
    expect(header()).toBePartiallyChecked()

    act(() => header().click())
    expect(selected()).toEqual(['locked-1', 'plain-1'])
    expect(header()).toBeChecked()

    act(() => header().click())
    expect(selected()).toEqual([])
  })
})

describe('register row checkbox', () => {
  // The row's box is the shared Checkbox now (a button, not an <input>), so
  // the shift key comes from the click itself; a shift-click must still take
  // the run from the last row picked.
  const third = makeTransaction({ id: 'third-1', account_id: 'acc-1', amount: -5 })
  const selected = () => [...useUIStore.getState().selectedTransactionIds].sort()
  const rowBoxes = () =>
    screen
      .getAllByRole('checkbox')
      .filter((el) => el.getAttribute('aria-label') !== 'Select all transactions')

  beforeEach(() => {
    h.rows = [split, plain, third]
  })

  it('is named, and a shift-click selects the rows between', async () => {
    renderTable()
    await screen.findAllByText('Groceries')
    const boxes = rowBoxes()
    expect(boxes).toHaveLength(3)
    boxes.forEach((b) => expect(b.getAttribute('aria-label')).toMatch(/^Select /))

    fireEvent.click(boxes[0])
    expect(boxes[0]).toBeChecked()
    fireEvent.click(rowBoxes()[2], { shiftKey: true })
    expect(selected()).toEqual(['plain-1', 'split-1', 'third-1'])
  })
})

describe('register select linked', () => {
  // A row read before the server served has_sync_source carries only
  // sync_source. The bank glyph counted it as linked; Select linked did not.
  const legacyBankRow = makeTransaction({
    id: 'legacy-bank',
    account_id: 'acc-1',
    amount: -18,
    category_id: 'cat-groceries',
    cleared: 'cleared',
    has_sync_source: false,
    sync_source: 'simplefin',
  })

  it('selects every row with a bank record, by the same rule as the bank glyph', async () => {
    h.rows = [plain, legacyBankRow]
    renderTable()
    await screen.findAllByText('Groceries')
    act(() => screen.getByRole('button', { name: 'Select linked transactions' }).click())
    expect([...useUIStore.getState().selectedTransactionIds]).toEqual(['legacy-bank'])
  })
})

describe('register click-away deselect', () => {
  const press = (el: Element) =>
    act(() => {
      el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    })
  const selectedCount = () => useUIStore.getState().selectedTransactionIds.size

  beforeEach(() => {
    h.rows = [plain]
  })

  async function renderSelected() {
    renderTable()
    await screen.findByText('Groceries')
    act(() => useUIStore.getState().selectAllTransactions(['plain-1']))
    expect(selectedCount()).toBe(1)
  }

  it('a press on page chrome clears the selection', async () => {
    await renderSelected()
    press(screen.getByRole('button', { name: 'Payee' }))
    expect(selectedCount()).toBe(0)
  })

  it('a press on a row, even one of its cells, keeps it', async () => {
    await renderSelected()
    press(document.querySelector('[data-txn-id="plain-1"] .txn-col--memo')!)
    expect(selectedCount()).toBe(1)
  })

  it('a press on the selection bar keeps it', async () => {
    await renderSelected()
    press(document.querySelector('.fsb')!)
    expect(selectedCount()).toBe(1)
  })

  it('a press on the select-all control keeps it (it acts on the selection)', async () => {
    await renderSelected()
    press(screen.getByRole('checkbox', { name: 'Select all transactions' }))
    expect(selectedCount()).toBe(1)
  })

  it('a press in a menu portalled outside the app root keeps it', async () => {
    await renderSelected()
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    document.body.appendChild(menu)
    press(menu)
    menu.remove()
    expect(selectedCount()).toBe(1)
  })
})

describe('register duplicate bar', () => {
  const row = (id: string) =>
    makeTransaction({ id, account_id: 'acc-1', amount: -20, category_id: 'cat-groceries' })
  const pair = (id: string, synced: string, manual: string) => ({
    id,
    synced_transaction_id: synced,
    manual_transaction_id: manual,
    confidence_score: 0.9,
    status: 'pending',
    created_at: `2026-08-0${id.at(-1)}T00:00:00Z`,
  })

  it('spins only the Dismiss that was pressed', async () => {
    // Both bars read rejectMatch.isPending, so dismissing one pair spun the
    // Dismiss on every duplicate in the register.
    h.rows = [row('a-bank'), row('a-typed'), row('b-bank'), row('b-typed')]
    h.matches = [pair('m1', 'a-bank', 'a-typed'), pair('m2', 'b-bank', 'b-typed')]
    h.reject = { mutate: () => {}, isPending: true, variables: 'm1' }
    renderTable()
    await screen.findAllByText('Groceries')
    const bars = Array.from(document.querySelectorAll('.txn-duplicate-group'))
    expect(bars).toHaveLength(2)
    const dismissIn = (bar: Element) =>
      within(bar as HTMLElement).getByRole('button', { name: 'Dismiss' })
    expect(dismissIn(bars[0])).toHaveAttribute('aria-busy', 'true')
    expect(dismissIn(bars[1])).not.toHaveAttribute('aria-busy')
  })
})
