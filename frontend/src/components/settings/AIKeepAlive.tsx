import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../api/client'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { KEEP_ALIVE_CHOICES, KEEP_ALIVE_DEFAULT, KEEP_ALIVE_SETTING } from './keepAlive'
import './AISettings.css'

/**
 * How long Ollama keeps a model loaded after a request. Ollama's own five
 * minutes meant a question asked after a pause waited for the model to load
 * again; every call now asks for this instead.
 */
export function AIKeepAlive() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const value = settings?.find((s) => s.key === KEEP_ALIVE_SETTING)?.value || KEEP_ALIVE_DEFAULT

  async function save(next: string) {
    try {
      await updateSetting.mutateAsync({ key: KEEP_ALIVE_SETTING, value: next })
      toast.success('Saved')
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  return (
    <div className="settings-row">
      <div>
        <label className="settings-row__label" htmlFor="ai-keep-alive">
          Keep the model loaded for
        </label>
        <div className="settings-row__desc">
          After the last question, so the next one does not wait for the model to load. A loaded
          model holds its GPU or RAM memory the whole time.
        </div>
      </div>
      <select
        id="ai-keep-alive"
        className="settings-select"
        value={value}
        onChange={(e) => void save(e.target.value)}
      >
        {KEEP_ALIVE_CHOICES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  )
}
