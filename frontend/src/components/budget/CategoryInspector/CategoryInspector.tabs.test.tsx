/**
 * The category panel's three tabs, and the "Overspent in ..." section that is
 * the detail behind the small line under Available.
 */
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCategory } from '../../../test-utils/factories'

const state = vi.hoisted(() => ({
  selected: new Set<string>(),
  categories: [] as unknown[],
  overspent: [] as { category_id: string; amount: number }[],
  history: [] as { partial_month: boolean; available: number }[],
}))

vi.mock('../../../stores/uiStore', () => ({
  useUIStore: (sel: (s: unknown) => unknown) =>
    sel({
      selectedCategoryIds: state.selected,
      categoryInspectorOpen: true,
      setCategoryInspectorOpen: vi.fn(),
      clearCategorySelection: vi.fn(),
    }),
}))
vi.mock('../../../stores/appStore', () => ({
  useAppStore: (sel: (s: unknown) => unknown) => sel({ selectedMonth: '2026-09-01' }),
}))
vi.mock('../../../api/budgets', () => ({
  useBudgetMonth: () => ({
    data: { category_balances: [], overspent_last_month: state.overspent },
  }),
}))
vi.mock('../../../api/reports', () => ({
  useCategoryHistoryReport: () => ({ data: { months: state.history } }),
}))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: state.categories }),
  useArchiveCategories: () => ({ mutateAsync: vi.fn() }),
  useUnarchiveCategories: () => ({ mutateAsync: vi.fn() }),
}))
vi.mock('../DeleteCategoryModal/useDeleteCategoryFlow', () => ({
  useDeleteCategoryFlow: () => ({ requestDelete: vi.fn(), modal: null }),
}))
// The sections are their own components; this file is about where each one is.
vi.mock('./AvailableBreakdown', () => ({ AvailableBreakdown: () => <div>AvailableBreakdown</div> }))
vi.mock('./TargetSection', () => ({
  TargetSection: ({ categoryId }: { categoryId: string }) => {
    // What the real one holds while its edit form is open.
    const [openedOn] = useState(categoryId)
    return <div data-opened-on={openedOn}>TargetSection</div>
  },
}))
vi.mock('./AutoAssignSection', () => ({ AutoAssignSection: () => <div>AutoAssignSection</div> }))
vi.mock('./CategoryNotesSection', () => ({
  CategoryNotesSection: () => <div>CategoryNotesSection</div>,
}))
vi.mock('./CategorySubtitleSection', () => ({ CategorySubtitleSection: () => null }))
vi.mock('./TagsSection', () => ({ TagsSection: () => <div>TagsSection</div> }))
vi.mock('./HistorySection', () => ({ HistorySection: () => <div>HistorySection</div> }))
vi.mock('./ClassificationSection', () => ({ ClassificationSection: () => null }))
vi.mock('./MonthSummary', () => ({ MonthSummary: () => null }))

import { CategoryInspector } from './CategoryInspector'

const dining = makeCategory({ id: 'dining', name: 'Dining' })
const rent = makeCategory({ id: 'rent', name: 'Rent', note: 'Due on the 1st' })

function show(...selected: string[]) {
  state.categories = [dining, rent]
  state.selected = new Set(selected)
  render(<CategoryInspector budgetId="b1" />)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 17, 12))
  state.overspent = []
  state.history = []
  return () => vi.useRealTimers()
})

describe('CategoryInspector tabs', () => {
  it('opens on Plan, with the other two out of sight', () => {
    show('dining')
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('TargetSection').closest('[inert]')).toBeNull()
    expect(screen.getByText('HistorySection').closest('[inert]')).not.toBeNull()
  })

  it('takes no room for a tab that is not open', () => {
    // Held at the tallest tab, as a dialog is, the panel scrolled past blank
    // space and pushed Archive and Delete below it.
    show('dining')
    expect(screen.getByText('HistorySection').closest('[inert]')).toHaveClass('hidden')
  })

  it('shows notes and tags on Notes', async () => {
    show('dining')
    await userEvent.click(screen.getByRole('tab', { name: 'Notes' }))
    expect(screen.getByText('CategoryNotesSection').closest('[inert]')).toBeNull()
    expect(screen.getByText('TagsSection').closest('[inert]')).toBeNull()
    expect(screen.getByText('TargetSection').closest('[inert]')).not.toBeNull()
  })

  it('says on the tab that there is a note to read', () => {
    show('rent')
    expect(screen.getByRole('tab', { name: 'Notes (1)' })).toBeInTheDocument()
  })

  it('starts the target section afresh for each envelope', () => {
    // An edit left open on Dining would have saved its amount onto Rent.
    state.categories = [dining, rent]
    state.selected = new Set(['dining'])
    const { rerender } = render(<CategoryInspector budgetId="b1" />)
    state.selected = new Set(['rent'])
    rerender(<CategoryInspector budgetId="b1" />)
    expect(screen.getByText('TargetSection')).toHaveAttribute('data-opened-on', 'rent')
  })

  it('draws no tabs for several categories, which have only a plan', () => {
    show('dining', 'rent')
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.getByText('AutoAssignSection')).toBeInTheDocument()
  })
})

describe('Overspent last month in the panel', () => {
  it('says the month, the amount, what paid for it and how often', () => {
    state.overspent = [{ category_id: 'dining', amount: 64 }]
    state.history = [-64, -27, 0, 12, -18, 5].map((available) => ({
      available,
      partial_month: false,
    }))
    show('dining')
    expect(screen.getByText(/Overspent in Aug/)).toBeInTheDocument()
    expect(screen.getByText(/[-−]\$64\.00/)).toBeInTheDocument()
    expect(screen.getByText(/Taken from Sep.* Ready to Assign/)).toBeInTheDocument()
    expect(screen.getByText('3 of last 6 months')).toBeInTheDocument()
  })

  it('leaves out how often when it was only last month', () => {
    state.overspent = [{ category_id: 'dining', amount: 64 }]
    state.history = [-64, 3].map((available) => ({ available, partial_month: false }))
    show('dining')
    expect(screen.getByText(/Overspent in Aug/)).toBeInTheDocument()
    expect(screen.queryByText(/of last/)).toBeNull()
  })

  it('is not there for an envelope that ended last month above zero', () => {
    state.overspent = [{ category_id: 'rent', amount: 64 }]
    show('dining')
    expect(screen.queryByText(/Overspent in/)).toBeNull()
  })
})
