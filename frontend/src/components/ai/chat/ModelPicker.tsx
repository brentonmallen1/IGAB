import { useOllamaModels } from '../../../api/ai'
import { modelOptions } from './chatModel'
import { Select } from '../../ui'

/**
 * The model one chat runs on.
 *
 * A native select on purpose: it is the one control here that has to work
 * the same in a 360px side column and in a phone sheet, with a keyboard and
 * a screen reader, and it already does all of that.
 */
export function ModelPicker({
  value,
  onChange,
  id,
}: {
  value: string | null
  onChange: (model: string) => void
  id?: string
}) {
  const { data: models } = useOllamaModels()
  const options = modelOptions(models, value)
  if (options.length === 0) return null
  return (
    <Select
      id={id}
      size="sm"
      className="chat-model"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value)}
      aria-label={id ? undefined : 'Model for this chat'}
      title="Model for this chat only"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  )
}
