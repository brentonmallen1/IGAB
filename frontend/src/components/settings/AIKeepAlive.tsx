import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../api/client'
import { useSettings, useUpdateSetting } from '../../api/settings'
import { KEEP_ALIVE_CHOICES, KEEP_ALIVE_SETTING, shownKeepAlive } from './keepAlive'
import './AISettings.css'
import { Field, Select } from '../ui'

/**
 * How long Ollama keeps a model loaded after a request. Ollama's own five
 * minutes meant a question asked after a pause waited for the model to load
 * again; every call now asks for this instead.
 */
export function AIKeepAlive() {
  const { data: settings } = useSettings()
  const updateSetting = useUpdateSetting()
  const value = shownKeepAlive(settings?.find((s) => s.key === KEEP_ALIVE_SETTING)?.value)

  async function save(next: string) {
    try {
      await updateSetting.mutateAsync({ key: KEEP_ALIVE_SETTING, value: next })
      toast.success('Saved')
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Save failed'))
    }
  }

  return (
    <Field
      inline="desktop"
      className="settings-field"
      label="Keep the model loaded for"
      hint={
        <>
          After the last question, so the next one does not wait for the model to load. A loaded
          model holds its GPU or RAM memory the whole time, and a separate chat or receipt model is
          held too.
        </>
      }
    >
      <Select
        className="settings-control"
        value={value}
        onChange={(e) => void save(e.target.value)}
      >
        {KEEP_ALIVE_CHOICES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </Select>
    </Field>
  )
}
