import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BudgetTable } from './BudgetTable'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { makeCategory } from '../../../test-utils/factories'
import type { CategoryGroup } from '../../../types'

/**
 * Changing month keeps what narrows the grid.
 *
 * The table used to draw nothing but "Loading..." until the new month came
 * in. That took the filter bar down with the rows, and the bar clears the
 * search as it goes, so the search was lost on every month nobody had opened
 * yet.
 */

const months = vi.hoisted(() => ({
  data: {} as Record<string, { category_balances: unknown[] } | undefined>,
  failed: '2026-08-01',
}))

vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => false }))
vi.mock('../../../api/categories', () => ({
  useCategoryGroups: () => ({
    data: [{ id: 'g1', name: 'Everyday', is_system: false } as CategoryGroup],
    isLoading: false,
  }),
  useCategories: () => ({
    data: [makeCategory({ id: 'c1', name: 'Groceries', category_group_id: 'g1' })],
    isLoading: false,
  }),
  useUpdateCategory: () => ({ mutate: vi.fn() }),
  useCreateCategoryGroup: () => ({ mutate: vi.fn() }),
  useReorderCategoryGroups: () => ({ mutate: vi.fn() }),
  useDeleteCategories: () => ({ mutateAsync: vi.fn() }),
  deletePreviewOptions: () => ({ queryKey: ['noop'], queryFn: async () => ({}) }),
}))
vi.mock('../ArchivedCategoriesModal/ArchivedCategoriesModal', () => ({
  ArchivedCategoriesModal: () => null,
}))
vi.mock('../../../api/budgets', () => ({
  useBudgetMonth: (_: string, month: string) => ({
    data: months.data[month],
    isLoading: months.data[month] === undefined && month !== months.failed,
  }),
}))
vi.mock('../../../api/budgetFilters', () => ({ useBudgetFilters: () => ({ data: [] }) }))
vi.mock('../../../api/budgetViews', () => ({ useBudgetViews: () => ({ data: [] }) }))
vi.mock('../CreditCardsSection/CreditCardsSection', () => ({ CreditCardsSection: () => null }))
vi.mock('../CategoryGroupRow/CategoryGroupRow', () => ({
  CategoryGroupRow: ({ group }: { group: CategoryGroup }) => <div>{group.name}</div>,
}))

const balance = (target_status: string) => ({
  category_balances: [{ category_id: 'c1', assigned: 0, activity: 0, available: 0, target_status }],
})

beforeEach(() => {
  months.data = { '2026-10-01': balance('underfunded') }
  useAppStore.setState({ currentBudgetId: 'b1', selectedMonth: '2026-10-01' })
  useUIStore.setState({
    activeFilterId: null,
    activeViewId: null,
    activeQuickFilter: null,
    categorySearch: '',
    collapsedGroups: new Set(),
  })
})

const mount = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BudgetTable />
    </QueryClientProvider>
  )

const goTo = (month: string) => act(() => useAppStore.setState({ selectedMonth: month }))

describe('changing month', () => {
  it('keeps the search while the new month loads', () => {
    mount()
    act(() => useUIStore.setState({ categorySearch: 'groc' }))
    goTo('2026-09-01')
    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(useUIStore.getState().categorySearch).toBe('groc')
  })

  it('draws no rows from a month that has not loaded', () => {
    mount()
    expect(screen.getByText('Everyday')).toBeInTheDocument()
    goTo('2026-09-01')
    expect(screen.queryByText('Everyday')).toBeNull()
  })

  it('says why Underfunded is empty in a month ahead, and offers what is pending', () => {
    months.data['2026-11-01'] = balance('pending')
    useUIStore.setState({ activeQuickFilter: 'underfunded' })
    mount()
    expect(screen.getByText('Everyday')).toBeInTheDocument()

    goTo('2026-11-01')
    expect(useUIStore.getState().activeQuickFilter).toBe('underfunded')
    expect(screen.getByText(/Nothing is underfunded in November/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show 1 pending' }))
    expect(screen.getByText('Everyday')).toBeInTheDocument()
  })

  it('blames the search, not the filter, when a search is what matches nothing', () => {
    // The one envelope is underfunded: "Nothing is underfunded" was untrue.
    useUIStore.setState({ activeQuickFilter: 'underfunded', categorySearch: 'zzz' })
    mount()
    expect(screen.getByText('No categories match.')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing is/)).toBeNull()
  })

  it('claims nothing about a month that failed to load', () => {
    useUIStore.setState({ activeQuickFilter: 'underfunded' })
    mount()
    goTo(months.failed)
    expect(screen.queryByText('Loading...')).toBeNull()
    expect(screen.queryByText(/Nothing is/)).toBeNull()
  })
})
