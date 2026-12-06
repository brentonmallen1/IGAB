import { Link } from 'react-router-dom'

import { useMemories } from '../../api/aiChat'
import { useAppStore } from '../../stores/appStore'
import { Button } from '../ui'
import { keptLine, MEMORY_PAGE } from './memoryKept'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'

const KEY = 'ai_memory_enabled'

/**
 * Whether the assistant keeps what the household tells it between
 * conversations, and the way to what it has kept: AI Activity → Memory,
 * where it can be read and deleted whether this is on or off. The switch
 * used to only name that page in its description, with no way to get there.
 */
export function AIMemorySettings() {
  const { isOn, toggle, busy } = useServedSettings()
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data } = useMemories(budgetId ?? null)
  const kept = keptLine(data?.memories.length)

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">What the assistant remembers</div>
      <SettingsToggle
        label="Remember between conversations"
        desc="Plans you mention, and what you decided about things you thought of buying. Shared by everyone on the budget. Each thing it keeps is shown on the answer that kept it, with Forget beside it."
        checked={isOn(KEY)}
        disabled={busy}
        onChange={() => void toggle(KEY)}
      />
      <div className="settings-row">
        <div className="settings-row__desc">{kept}</div>
        <Button asChild variant="link" size="sm">
          <Link to={MEMORY_PAGE}>See what it remembers</Link>
        </Button>
      </div>
    </div>
  )
}
