import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Sparkles } from 'lucide-react'
import { useAppStore } from '../../stores/appStore'
import { PageHeader } from '../../components/ui/PageHeader'
import { Tabs } from '../../components/ui'
import { AI_ACTIVITY_TABS, resolveTab, TAB_PARAM, type AIActivityTab } from './aiActivityTabs'
import { ScansTab } from './tabs/ScansTab'
import { ChatsTab } from './tabs/ChatsTab'
import { MemoryTab } from './tabs/MemoryTab'
import { ModelCallsTab } from './tabs/ModelCallsTab'
import './AIActivityPage.css'

/**
 * What the AI has done, in three views.
 *
 * Shell-plus-tab-router, the same shape as ReportsPage and GuidePage. The page
 * was one list of scan jobs; the model-call log needed somewhere to live, and
 * so did the chat history, and three flat sections stacked down one page would
 * have buried the one you came for.
 */
export function AIActivityPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const [searchParams, setSearchParams] = useSearchParams()
  const [tab, setTab] = useState<AIActivityTab>('scans')
  // A link can name a tab (`/ai-activity?tab=chats`, from the chat list). It
  // holds until a tab is picked here, which drops it from the address.
  const linked = searchParams.get(TAB_PARAM)
  const active = resolveTab(linked ?? tab)
  function pick(id: AIActivityTab) {
    setTab(id)
    if (linked) setSearchParams({}, { replace: true })
  }
  const definition = AI_ACTIVITY_TABS.find((t) => t.id === active)!

  return (
    <>
      <PageHeader
        title="AI Activity"
        titleNode={
          <>
            <Sparkles size={18} />
            AI Activity
          </>
        }
      />
      <div className="ai-activity page-fill">
        <Tabs
          label="AI activity views"
          className="ai-activity__tabs"
          value={active}
          onValueChange={pick}
          options={AI_ACTIVITY_TABS.map((t) => ({ value: t.id, label: t.label }))}
        />

        {/* A label is not enough for the second, less technical person this app
          is built for — each tab says what it is. */}
        <p className="ai-activity__desc">{definition.blurb}</p>

        {budgetId && active === 'scans' && <ScansTab budgetId={budgetId} />}
        {budgetId && active === 'chats' && <ChatsTab budgetId={budgetId} />}
        {budgetId && active === 'memory' && <MemoryTab budgetId={budgetId} />}
        {budgetId && active === 'calls' && <ModelCallsTab budgetId={budgetId} />}
      </div>
    </>
  )
}
