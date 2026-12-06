import { useAIStatus } from '../../api/ai'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { useServedSettings } from './useServedSettings'
import { ACTIONS_ENABLED_KEY, ACTION_KINDS, ACTION_MODE_LABELS } from './aiActions'
import './AISettings.css'
import { Field, Select } from '../ui'

/**
 * What the assistant may change, and how each kind of change is decided.
 *
 * Off as shipped. Switched on, every kind asks: the assistant proposes, and
 * nothing happens until someone presses Confirm on the card. Loosening a kind
 * past that is a choice made here, by an admin, never by the assistant.
 */
export function AIActionSettings() {
  const { value: served, isOn, save, toggle, busy } = useServedSettings()
  const { data: status } = useAIStatus()
  const enabled = isOn(ACTIONS_ENABLED_KEY)

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">What the assistant may change</div>

      <SettingsToggle
        label="Let the assistant change the budget"
        desc="Off, it only reads and suggests. On, it can propose the changes below, and each one waits for you to confirm it unless you choose otherwise."
        checked={enabled}
        disabled={busy}
        onChange={() => void toggle(ACTIONS_ENABLED_KEY)}
      />

      {enabled && (
        <>
          {ACTION_KINDS.map((kind) => (
            <Field
              key={kind.key}
              inline="desktop"
              className="settings-field"
              label={kind.label}
              hint={kind.desc}
            >
              <Select
                className="settings-control"
                value={served(kind.key)}
                disabled={busy}
                onChange={(e) => void save(kind.key, e.target.value)}
              >
                {Object.entries(ACTION_MODE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
          ))}

          {/* The server's verdict on the settings as saved — the same one the
              chat panel's standing line is worded from. */}
          {status?.chat_trust === 'unasked' && (
            <p className="ai-settings__caution" role="note">
              With a kind set to “Always allow” or “Ask once per chat”, the assistant can change the
              budget without a confirmation in front of you. It reads payee names and memos from
              your bank, and text in those could mislead it. Every change can still be undone from
              Activity.
            </p>
          )}
        </>
      )}
    </div>
  )
}
