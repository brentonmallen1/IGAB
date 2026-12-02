import toast from 'react-hot-toast'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { apiErrorMessage } from '../../api/client'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'

const KEY = 'ai_memory_enabled'
const COACH_KEY = 'ai_coach_enabled'
const COACH_LINKS_KEY = 'ai_coach_on_links'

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
      <AICoachSettings />
    </div>
  )
}

/**
 * Whether a question about buying something is met with the figures and a
 * question back. How direct it is about it is each person's own setting,
 * under Settings → Account; these two are the household's.
 */
function AICoachSettings() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const on = (key: string) => settings?.find((s) => s.key === key)?.value === 'true'

  async function toggle(key: string) {
    try {
      await updateSetting.mutateAsync({ key, value: on(key) ? 'false' : 'true' })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  return (
    <>
      <div className="settings-subsection__title">When someone is weighing a purchase</div>
      <SettingsToggle
        label="Think it through with them"
        desc="Asked whether to buy something, the assistant gives what the purchase would leave and what it is beside the wishlist, then asks a question at a time. It never says whether to buy. Each person sets how direct it is under Settings → Account."
        checked={on(COACH_KEY)}
        disabled={!settings || updateSetting.isPending}
        onChange={() => void toggle(COACH_KEY)}
      />
      {on(COACH_KEY) && (
        <SettingsToggle
          label="Also when a link is pasted with no question"
          desc="Off, a pasted product link is just a link. On, it starts the same conversation."
          checked={on(COACH_LINKS_KEY)}
          disabled={!settings || updateSetting.isPending}
          onChange={() => void toggle(COACH_LINKS_KEY)}
        />
      )}
    </>
  )
}
