import toast from 'react-hot-toast'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { useAIStatus } from '../../api/ai'
import { apiErrorMessage } from '../../api/client'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import { ACTIONS_ENABLED_KEY, ACTION_KINDS, ACTION_MODE_LABELS } from './aiActions'
import './AISettings.css'

/**
 * What the assistant may change, and how each kind of change is decided.
 *
 * Off as shipped. Switched on, every kind asks: the assistant proposes, and
 * nothing happens until someone presses Confirm on the card. Loosening a kind
 * past that is a choice made here, by an admin, never by the assistant.
 */
export function AIActionSettings() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const { data: status } = useAIStatus()
  // The server serves every setting, defaults included, so the page shows
  // what is in force and keeps no fallback of its own.
  const served = (key: string) => settings?.find((s) => s.key === key)?.value ?? ''
  const enabled = served(ACTIONS_ENABLED_KEY) === 'true'

  async function save(key: string, value: string) {
    try {
      await updateSetting.mutateAsync({ key, value })
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  return (
    <div className="settings-subsection">
      <div className="settings-subsection__title">What the assistant may change</div>

      <SettingsToggle
        label="Let the assistant change the budget"
        desc="Off, it only reads and suggests. On, it can propose the changes below, and each one waits for you to confirm it unless you choose otherwise."
        checked={enabled}
        disabled={updateSetting.isPending}
        onChange={() => void save(ACTIONS_ENABLED_KEY, enabled ? 'false' : 'true')}
      />

      {enabled && (
        <>
          {ACTION_KINDS.map((kind) => (
            <div className="settings-row" key={kind.key}>
              <div>
                <label className="settings-row__label" htmlFor={kind.key}>
                  {kind.label}
                </label>
                <div className="settings-row__desc">{kind.desc}</div>
              </div>
              <select
                id={kind.key}
                className="settings-select"
                value={served(kind.key)}
                disabled={updateSetting.isPending}
                onChange={(e) => void save(kind.key, e.target.value)}
              >
                {Object.entries(ACTION_MODE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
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
