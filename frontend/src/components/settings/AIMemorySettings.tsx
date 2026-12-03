import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'

const KEY = 'ai_memory_enabled'

/**
 * Whether the assistant keeps what the household tells it between
 * conversations. What it has kept is under AI Activity → Memory, where it
 * can be read and deleted whether this is on or off.
 */
export function AIMemorySettings() {
  const { isOn, toggle, busy } = useServedSettings()

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">What the assistant remembers</div>
      <SettingsToggle
        label="Remember between conversations"
        desc="Plans you mention, and what you decided about things you thought of buying. Shared by everyone on the budget. Each thing it keeps is shown on the answer that kept it, and all of it is listed under AI Activity → Memory, with Forget on both."
        checked={isOn(KEY)}
        disabled={busy}
        onChange={() => void toggle(KEY)}
      />
    </div>
  )
}
