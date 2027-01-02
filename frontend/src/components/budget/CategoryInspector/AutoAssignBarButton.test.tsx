/** Auto-Assign from the selection bar: it names how many categories it covers,
 *  and a row sends every one of them. */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CategoryBalance } from '../../../types'
import type { TargetCoverMode } from '../../../utils/targetCover'
import { makeCategory } from '../../../test-utils/factories'

const state = vi.hoisted(() => ({
  mode: 'ask' as TargetCoverMode,
  balances: [] as unknown[],
}))
const mutate = vi.hoisted(() => vi.fn())
const mutateAsync = vi.hoisted(() => vi.fn())

vi.mock('../../../stores/appStore', () => ({
  useAppStore: (sel: (s: unknown) => unknown) =>
    sel({ selectedMonth: '2026-07-01', targetCoverMode: state.mode }),
}))
vi.mock('../../../api/budgets', () => ({
  useBudgetMonth: () => ({ data: { category_balances: state.balances } }),
}))
vi.mock('../../../api/categoryHistory', () => ({
  useCategoryHistoryBatch: () => ({ data: [] }),
  useAutoAssign: () => ({ mutate, mutateAsync, isPending: false }),
}))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({
    data: [
      makeCategory({ id: 'groceries', name: 'Groceries' }),
      makeCategory({ id: 'dining', name: 'Dining' }),
      makeCategory({ id: 'rent', name: 'Rent' }),
    ],
  }),
}))
vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => false }))

import { AutoAssignBarButton } from './AutoAssignBarButton'

beforeEach(() => {
  mutate.mockReset()
  state.mode = 'target'
  state.balances = ['groceries', 'dining', 'rent'].map(
    (category_id) =>
      ({
        category_id,
        target_assigned: 100,
        cover_target_assigned: null,
      }) as unknown as CategoryBalance
  )
})

describe('AutoAssignBarButton', () => {
  it('covers every selected category', () => {
    render(<AutoAssignBarButton budgetId="b1" categoryIds={['groceries', 'dining', 'rent']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto-assign (3)' }))
    const row = screen.getByRole('menuitem', { name: /Target Amount/ })
    expect(row).toHaveTextContent('$300.00')
    fireEvent.click(row)
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'target_amount',
        categoryIds: ['groceries', 'dining', 'rent'],
      })
    )
  })

  it('resets them from the same menu', () => {
    render(<AutoAssignBarButton budgetId="b1" categoryIds={['groceries', 'dining']} />)
    fireEvent.click(screen.getByRole('button', { name: 'Auto-assign (2)' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Reset to zero/ }))
    expect(mutate).toHaveBeenCalledWith(expect.objectContaining({ action: 'reset' }))
  })
})
