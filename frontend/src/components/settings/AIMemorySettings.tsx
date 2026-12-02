import toast from 'react-hot-toast'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { apiErrorMessage } from '../../api/client'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'

const KEY = 'ai_memory_enabled'

/**
 * Whether the assistant keeps what the household tells it between
 * conversations. What it has kept is under AI Activity → Memory, where it
 * can be read and deleted whether this is on or off.
 */
export function AIMemorySettings() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const enabled = settings?.find((s) => s.key === KEY)?.value === 'true'

  async function toggle() {
    try {
      await updateSetting.mutateAsync({ key: KEY, value: enabled ? 'false' : 'true' })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">What the assistant remembers</div>
      <SettingsToggle
        label="Remember between conversations"
        desc="Plans you mention, and what you decided about things you thought of buying. Shared by everyone on the budget. Each thing it keeps is shown on the answer that kept it, and all of it is listed under AI Activity → Memory, with Forget on both."
        checked={enabled}
        // Not until the served value is in: the switch would otherwise show
        // "off" for a moment over a setting that is on.
        disabled={!settings || updateSetting.isPending}
        onChange={() => void toggle()}
      />
    </div>
  )
}
