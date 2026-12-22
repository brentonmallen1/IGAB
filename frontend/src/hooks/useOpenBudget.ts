import { useEffect } from 'react'
import { useBudgets } from '../api/budgets'
import { useAppStore } from '../stores/appStore'

/**
 * The budget that is open, or null when none is.
 *
 * A persisted budget id can outlive the budget itself (deleted budget,
 * recreated database, a restore). Such an id counts as no budget, and is
 * cleared. Two readers decide by this: the budget shell, which sends you to
 * the picker without one, and System, which drops the shell instead — a
 * restore is exactly when System is needed and the budget is gone.
 *
 * The !isFetching guard keeps a mid-refetch cached list (isSuccess stays
 * true) from condemning a just-created budget that only the in-flight
 * response knows about.
 */
export function useOpenBudget(): string | null {
  const currentBudgetId = useAppStore((s) => s.currentBudgetId)
  const clearCurrentBudget = useAppStore((s) => s.clearCurrentBudget)
  const { data: budgets, isSuccess, isFetching } = useBudgets()
  const stale =
    currentBudgetId !== null &&
    isSuccess &&
    !isFetching &&
    !budgets.some((b) => b.id === currentBudgetId)

  useEffect(() => {
    if (stale) clearCurrentBudget()
  }, [stale, clearCurrentBudget])

  return stale ? null : currentBudgetId
}
