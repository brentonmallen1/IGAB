import { render, screen } from '@testing-library/react'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../stores/appStore'
import { SystemLayout } from './SystemLayout'

/**
 * System sits in the budget shell while a budget is open, and on its own
 * page otherwise. The shell is stood in for: what matters is which one
 * System lands in, and that it never lands on the picker — the shell's
 * redirect is the one place a restore could not be reached from.
 */

const served = vi.hoisted(() => ({
  budgets: [] as { id: string; name: string }[],
}))
vi.mock('../../api/budgets', () => ({
  useBudgets: () => ({ data: served.budgets, isSuccess: true, isFetching: false }),
}))
// Keeps the shell's one contract that matters here: no budget, off to the
// picker. A stand-in that skipped it would let System choose the shell for a
// stale id and still pass.
vi.mock('../../components/layout/MainLayout/MainLayout', async () => {
  const { useOpenBudget } = await import('../../hooks/useOpenBudget')
  const { Navigate } = await import('react-router-dom')
  return {
    MainLayout: () =>
      useOpenBudget() ? (
        <div data-testid="budget-shell">
          <Outlet />
        </div>
      ) : (
        <Navigate to="/budgets" replace />
      ),
  }
})

function renderSystem() {
  return render(
    <MemoryRouter initialEntries={['/system/ai']}>
      <Routes>
        <Route element={<SystemLayout />}>
          <Route path="/system/:section?" element={<p>System sections</p>} />
        </Route>
        <Route path="/budgets" element={<p>Budget picker</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  served.budgets = [{ id: 'b1', name: 'Household' }]
  useAppStore.setState({ currentBudgetId: null })
})

describe('where System sits', () => {
  it('opened from a budget, inside the budget shell, so the sidebar stays', () => {
    // Given a budget is open
    useAppStore.setState({ currentBudgetId: 'b1' })
    // When System opens
    renderSystem()
    // Then it renders in the shell
    expect(screen.getByTestId('budget-shell')).toContainElement(screen.getByText('System sections'))
  })

  it('with no budget open, on its own page', () => {
    // Given no budget is open
    // When System opens
    renderSystem()
    // Then it renders without the shell, and not on the picker
    expect(screen.queryByTestId('budget-shell')).toBeNull()
    expect(screen.getByText('System sections')).toBeInTheDocument()
    expect(screen.queryByText('Budget picker')).toBeNull()
  })

  it('with a remembered budget that no longer exists, on its own page and not the picker', () => {
    // Given the persisted id outlived its budget, as after a restore
    useAppStore.setState({ currentBudgetId: 'gone' })
    // When System opens
    renderSystem()
    // Then the restore controls are still reachable, and the stale id is cleared
    expect(screen.queryByText('Budget picker')).toBeNull()
    expect(screen.queryByTestId('budget-shell')).toBeNull()
    expect(screen.getByText('System sections')).toBeInTheDocument()
    expect(useAppStore.getState().currentBudgetId).toBeNull()
  })
})
