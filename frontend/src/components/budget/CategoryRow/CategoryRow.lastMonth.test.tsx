/**
 * The small "last month" line under Available: what the envelope was
 * overspent by when last month ended. It belongs to the figure above it, not a
 * second tap target beside it, and a phone has no room for it.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeCategory } from '../../../test-utils/factories'

const env = vi.hoisted(() => ({ mobile: false }))

vi.mock('../../../api/budgets', () => ({
  useBudgets: () => ({ data: [] }),
  useSetAssignment: () => ({ mutate: vi.fn() }),
}))
vi.mock('../../../api/targets', () => ({ useTarget: () => ({ data: null }) }))
vi.mock('../../../api/categories', () => ({ useUpdateCategory: () => ({ mutate: vi.fn() }) }))
vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => env.mobile }))
vi.mock('../CategoryDrag/CategoryDragContext', () => ({ useCategoryDrag: () => null }))
vi.mock('../TargetEditor', () => ({ TargetEditor: () => null }))
vi.mock('../MoveMoneyPopover/MoveMoneyPopover', () => ({
  MoveMoneyPopover: () => <div>move money</div>,
}))
vi.mock('../MoveMoneyPopover/MoveMoneyForm', () => ({ MoveMoneyForm: () => null }))
vi.mock('../../transactions/TransactionEditor/TransactionEditor', () => ({
  TransactionEditor: () => null,
}))
vi.mock('../TransactionsPeekModal/TransactionsPeekModal', () => ({
  TransactionsPeekModal: () => null,
}))

import { CategoryRow } from './CategoryRow'
import { useUIStore } from '../../../stores/uiStore'

function show(overspentLastMonth?: number) {
  render(
    <CategoryRow
      category={makeCategory({ id: 'dining', name: 'Dining' })}
      balance={undefined}
      overspentLastMonth={overspentLastMonth}
      budgetId="b1"
      month="2026-09-01"
    />
  )
}

beforeEach(() => {
  env.mobile = false
  useUIStore.setState({ showOverspentLastMonth: true })
})

describe('last month under Available', () => {
  it('says what the envelope was overspent by', () => {
    show(64)
    expect(screen.getByText(/last month/).textContent).toMatch(/last month [-−]\$64\.00/)
  })

  it('draws nothing for an envelope that was not overspent', () => {
    show()
    expect(screen.queryByText(/last month/)).toBeNull()
  })

  it('draws nothing when it is turned off', () => {
    useUIStore.setState({ showOverspentLastMonth: false })
    show(64)
    expect(screen.queryByText(/last month/)).toBeNull()
  })

  it('leaves the row to the figures on a phone', () => {
    env.mobile = true
    show(64)
    expect(screen.queryByText(/last month/)).toBeNull()
  })

  it('does what the figure above it does when pressed', async () => {
    show(64)
    await userEvent.click(screen.getByText(/last month/))
    expect(screen.getByText('move money')).toBeInTheDocument()
  })
})
