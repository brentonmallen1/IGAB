import { Outlet } from 'react-router-dom'
import { MainLayout } from '../../components/layout/MainLayout/MainLayout'
import { useOpenBudget } from '../../hooks/useOpenBudget'
import './SystemPage.css'

/**
 * Where System sits: inside the budget shell while a budget is open, on its
 * own page otherwise.
 *
 * Opened from a budget, System is one more settings page, and the sidebar
 * vanishing under you made it feel like leaving the app. Without a budget it
 * cannot be in the shell — the shell sends you to the picker — and that is
 * the case System exists for: the database is empty or replaced, and the way
 * back is a server backup (see SystemPage).
 *
 * Both decide by `useOpenBudget`, so a stale persisted id lands here on the
 * standalone page instead of being redirected away from the restore button.
 */
export function SystemLayout() {
  const budgetId = useOpenBudget()
  if (budgetId) return <MainLayout />
  return (
    <div className="system-page">
      <Outlet />
    </div>
  )
}
