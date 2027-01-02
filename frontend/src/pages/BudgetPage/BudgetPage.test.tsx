/**
 * The ways into a category's transactions that the page owns.
 *
 * The peek is mounted once here, not per row, so a phone has a way in that is
 * not the sliver of an Activity figure (absent altogether in Dense rows).
 * Everything that is not that wiring is a stub: these tests are about which
 * category's transactions open, from where, and what "add a transaction"
 * hands on.
 */
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { CATEGORIES, stub } = vi.hoisted(() => ({
  CATEGORIES: [
    { id: 'c-dining', name: 'Dining Out', category_group_id: 'g1' },
    { id: 'c-fuel', name: 'Fuel', category_group_id: 'g1' },
  ],
  stub: (name: string) => ({ [name]: () => null }),
}))
vi.mock('../../components/budget/BudgetTable/BudgetTable', () => stub('BudgetTable'))
vi.mock('../../components/budget/CategoryInspector/CategoryInspector', () =>
  stub('CategoryInspector')
)
vi.mock('../../components/budget/CategoryInspector/AutoAssignBarButton', () =>
  stub('AutoAssignBarButton')
)
vi.mock('../../components/budget/CategoryInspector/CategoryMobileActions', () =>
  stub('CategoryMobileActions')
)
vi.mock('../../components/budget/BudgetFilterModal/BudgetFilterModal', () =>
  stub('BudgetFilterModal')
)
vi.mock('../../components/budget/BudgetViewModal/BudgetViewModal', () => stub('BudgetViewModal'))
vi.mock('../../components/budget/ManageViewsModal/ManageViewsModal', () => stub('ManageViewsModal'))
vi.mock('../../components/budget/ManageFiltersModal/ManageFiltersModal', () =>
  stub('ManageFiltersModal')
)
vi.mock('../../components/budget/MultiMonthSheet/MultiMonthSheet', () => stub('MultiMonthSheet'))
vi.mock('../../components/budget/TbaHero/TbaHero', () => stub('TbaHero'))
vi.mock('../../components/budget/LateArrivalsNote/LateArrivalsNote', () => stub('LateArrivalsNote'))
vi.mock('../../components/budget/ImportHistoryView/ImportHistoryView', () =>
  stub('ImportHistoryView')
)
vi.mock('../../components/imports/ImportReviewDialog/ImportReviewGate', () =>
  stub('ImportReviewGate')
)
vi.mock('../../components/common/BottomSheet/BottomSheet', () => stub('BottomSheet'))
vi.mock('../../components/common/ContextMenu/ContextMenu', () => stub('ContextMenu'))

// The two things the wiring hands on to, shown as what they were given.
vi.mock('../../components/budget/TransactionsPeekModal/TransactionsPeekModal', () => ({
  TransactionsPeekModal: (props: {
    scope: { categoryId: string; categoryName: string; month: string }
    onAddTransaction: () => void
  }) => (
    <div role="dialog" aria-label={`${props.scope.categoryName} transactions`}>
      <span data-testid="peek-scope">
        {props.scope.categoryId} {props.scope.month}
      </span>
      <button onClick={props.onAddTransaction}>Add transaction</button>
    </div>
  ),
}))
vi.mock('../../components/transactions/TransactionEditor/TransactionEditor', () => ({
  TransactionEditor: (props: { initialCategoryId: string }) => (
    <div data-testid="editor">new transaction in {props.initialCategoryId}</div>
  ),
}))

vi.mock('../../api/budgets', () => ({
  useBudgetMonth: () => ({ data: { late_arrivals: [] } }),
  useBudgets: () => ({ data: [{ id: 'b1', name: 'Home' }] }),
  useCreateBudget: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../../api/categories', () => ({
  useCategories: () => ({ data: CATEGORIES }),
  useCategoryGroups: () => ({ data: [{ id: 'g1', name: 'Everyday' }] }),
  useUpdateCategory: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useArchiveCategories: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
  useReorderCategories: () => ({ mutate: vi.fn() }),
}))
vi.mock('./useImportHistoryBounds', () => ({
  useImportHistoryBounds: () => ({ anchorMonth: null, showHistory: false }),
}))
vi.mock('../../components/budget/DeleteCategoryModal/useDeleteCategoryFlow', () => ({
  useDeleteCategoryFlow: () => ({ requestDelete: vi.fn(), modal: null }),
}))
vi.mock('../../hooks/useMediaQuery', () => ({ useIsMobile: () => false }))
vi.mock('../../hooks/useSwipeNavigation', () => ({ useSwipeNavigation: () => ({}) }))
vi.mock('../../hooks/useDeselectOnOutsidePointer', () => ({
  useDeselectOnOutsidePointer: () => undefined,
}))

import { useAppStore } from '../../stores/appStore'
import { useUIStore } from '../../stores/uiStore'
import { BudgetPage } from './BudgetPage'

function page(selected: string[] = []) {
  useUIStore.setState({ selectedCategoryIds: new Set(selected) })
  return render(
    <MemoryRouter>
      <BudgetPage />
    </MemoryRouter>
  )
}

beforeEach(() => {
  useAppStore.setState({ currentBudgetId: 'b1', selectedMonth: '2026-09-01' })
  useUIStore.setState({ activeModal: null, selectedCategoryIds: new Set() })
})

describe("BudgetPage: opening a category's transactions", () => {
  it('opens from the selection bar when one category is selected', () => {
    page(['c-fuel'])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Activity/ }))

    expect(screen.getByRole('dialog', { name: 'Fuel transactions' })).toBeInTheDocument()
    // That category, in the month the page is showing.
    expect(screen.getByTestId('peek-scope')).toHaveTextContent('c-fuel 2026-09-01')
  })

  it('offers no Activity on the bar for several categories', () => {
    // Whose transactions would it be? The bar keeps its other actions.
    page(['c-fuel', 'c-dining'])
    expect(screen.getByText('2 categories selected')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Activity/ })).not.toBeInTheDocument()
  })

  it('opens for whichever category a row or the inspector asks for', () => {
    // The row's Activity figure and the inspector's Spending line both ask
    // through the store; the page holds the one peek that answers, with
    // nothing selected at all.
    page()
    act(() => useUIStore.getState().openModal('category-activity', 'c-dining'))
    expect(screen.getByRole('dialog', { name: 'Dining Out transactions' })).toBeInTheDocument()
    expect(screen.getByTestId('peek-scope')).toHaveTextContent('c-dining 2026-09-01')
  })

  it('shows nothing for a category that no longer exists', () => {
    useUIStore.setState({
      activeModal: { kind: 'category-activity', editingId: 'c-gone', returnTo: null },
    })
    page()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hands "add a transaction" to the editor with the category filled in', () => {
    page(['c-fuel'])
    fireEvent.click(screen.getByRole('button', { name: /Activity/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }))

    // The peek closes and the editor opens on the same category.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('editor')).toHaveTextContent('new transaction in c-fuel')
  })
})
