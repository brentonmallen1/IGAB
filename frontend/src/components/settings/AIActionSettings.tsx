import toast from 'react-hot-toast'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { apiErrorMessage } from '../../api/client'
import { SettingsToggle } from './SettingsToggle/SettingsToggle'
import {
  ACTIONS_ENABLED_KEY,
  ACTION_KINDS,
  ACTION_MODES,
  actionMode,
  appliesUnasked,
} from './aiActions'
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
  const stored = (key: string) => settings?.find((s) => s.key === key)?.value ?? undefined
  const enabled = stored(ACTIONS_ENABLED_KEY) === 'true'
  const modes = ACTION_KINDS.map((kind) => actionMode(stored(kind.key)))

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
          {ACTION_KINDS.map((kind, i) => (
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
                value={modes[i]}
                disabled={updateSetting.isPending}
                onChange={(e) => void save(kind.key, e.target.value)}
              >
                {ACTION_MODES.map((mode) => (
                  <option key={mode.value} value={mode.value}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </div>
          ))}

          {appliesUnasked(modes) && (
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
