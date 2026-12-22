import { useEffect } from 'react'
import { Navigate, Outlet } from 'react-router-dom'
import { Sidebar } from '../Sidebar/Sidebar'
import { Header } from '../Header/Header'
import { OfflineBanner } from '../../pwa/OfflineBanner'
import { CardDueBanner } from '../../common/CardDueBanner/CardDueBanner'
import { BottomNav } from '../BottomNav/BottomNav'
import { MoreSheet } from '../MoreSheet/MoreSheet'
import { QuickAddSheet } from '../../transactions/QuickAddSheet/QuickAddSheet'
import { CommandPalette } from '../../palette/CommandPalette/CommandPalette'
import { GlobalShortcuts } from '../GlobalShortcuts'
import { ChatPanel } from '../../ai/chat/ChatPanel'
import { useAppStore } from '../../../stores/appStore'
import { useEdgeSwipeBack } from '../../../hooks/useEdgeSwipeBack'
import { useFollowTodayOnResume } from '../../../hooks/useFollowTodayOnResume'
import { useOpenBudget } from '../../../hooks/useOpenBudget'
import './MainLayout.css'

export function MainLayout() {
  const theme = useAppStore((s) => s.theme)
  // Null when no budget is open, or when the persisted id outlived its
  // budget; without a budget every page renders empty with no way back.
  const budgetId = useOpenBudget()
  // The installed PWA has no back gesture; the shell supplies one.
  const edgeBack = useEdgeSwipeBack()
  // Nor does it reload overnight: a budget left on this month follows the 1st.
  useFollowTodayOnResume()

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
  }, [theme])

  if (!budgetId) {
    return <Navigate to="/budgets" replace />
  }

  return (
    <div className="main-layout">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <Sidebar />
      <div className="main-layout__content" {...edgeBack}>
        <OfflineBanner />
        <Header />
        {/* Every page, once: a card bill that is due or past due. In flow
            between the header and the page, like the offline banner above,
            so it pushes the page scroller down rather than covering it. */}
        <CardDueBanner />
        <main id="main-content" className="main-layout__main">
          <Outlet />
        </main>
        {/* In flow as the last row of the content column, not position:fixed.
            A fixed nav is anchored to the layout viewport, which iOS slides out
            from under the visible area when the keyboard opens — and it can
            paint over any overlay that ranks below it. In flow, neither is
            possible by construction. */}
        <BottomNav />
      </div>
      {/* A sibling of the content column, not a child. Docked, it is a third
          column beside the page, so the register stays readable while you ask
          about it; floating (the default), it sits over the page's right side
          and the page's centred bars move clear of it (useFloatingPanel). */}
      <ChatPanel />
      <MoreSheet />
      <QuickAddSheet />
      <CommandPalette />
      <GlobalShortcuts />
    </div>
  )
}
