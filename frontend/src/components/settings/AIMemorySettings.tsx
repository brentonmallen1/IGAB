import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'

const KEY = 'ai_memory_enabled'
const COACH_KEY = 'ai_coach_enabled'
const COACH_LINKS_KEY = 'ai_coach_on_links'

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
  const { isOn, toggle, busy } = useServedSettings()

  return (
    <>
      <div className="settings-subsection__title">When someone is weighing a purchase</div>
      <SettingsToggle
        label="Think it through with them"
        desc="Asked whether to buy something, the assistant gives what the purchase would leave and what it is beside the wishlist, then asks a question at a time. It never says whether to buy. Each person sets how direct it is under Settings → Account."
        checked={isOn(COACH_KEY)}
        disabled={busy}
        onChange={() => void toggle(COACH_KEY)}
      />
      {isOn(COACH_KEY) && (
        <SettingsToggle
          label="Also when a link is pasted with no question"
          desc="Off, a pasted product link is just a link. On, it starts the same conversation."
          checked={isOn(COACH_LINKS_KEY)}
          disabled={busy}
          onChange={() => void toggle(COACH_LINKS_KEY)}
        />
      )}
    </>
  )
}
