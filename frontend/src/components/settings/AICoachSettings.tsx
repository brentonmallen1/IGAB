import { AIPromptSettings } from './AIPromptSettings'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'

const COACH_KEY = 'ai_coach_enabled'
const COACH_LINKS_KEY = 'ai_coach_on_links'

/**
 * Whether a question about buying something is met with the figures and a
 * question back. How direct it is about it is each person's own setting,
 * under Settings → Account; these two are the household's.
 */
export function AICoachSettings() {
  const { isOn, toggle, busy } = useServedSettings()

  return (
    <>
      <div className="settings-subsection__title">When someone is weighing a purchase</div>
      {/* The two halves of what it says, theirs to edit; the rules that keep
          it honest are added on the server whatever these hold. */}
      <SettingsToggle
        label="Think it through with them"
        desc="Asked whether to buy something, the assistant says what is already on the wishlist like it, the priority it would share an envelope with, and what the purchase would leave, then asks a question at a time. It never says whether to buy, or that you can afford it. Each person sets how direct it is under Settings → Account."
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
      {isOn(COACH_KEY) && <AIPromptSettings group="coach" />}
    </>
  )
}
