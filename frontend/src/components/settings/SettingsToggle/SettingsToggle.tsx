import { useId, type ReactNode } from 'react'
import { Switch } from '../../ui'

interface Props {
  label: string
  desc?: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

/**
 * An on/off setting: the whole row is the control, and the control is the
 * shared Switch.
 *
 * Fourteen settings rows used to put a bare checkbox after their text with
 * no <label>, so tapping the words did nothing, a screen reader heard an
 * unnamed checkbox, and on a phone the row wrapped and left a 13px box
 * floating alone under a paragraph, reading as decoration. Two AI rows had
 * their own switches instead, each with its own CSS. This is the one.
 *
 * Not a <Field>: a Field's note is not part of its label, and here a tap on
 * the description flips the setting too. The switch is named by the label
 * alone and described by the description, so a screen reader does not read
 * the paragraph as its name.
 */
export function SettingsToggle({ label, desc, checked, disabled, onChange }: Props) {
  const id = useId()
  return (
    <label
      className={`settings-row settings-toggle${disabled ? ' settings-toggle--disabled' : ''}`}
    >
      <span className="settings-toggle__text">
        <span id={`${id}-label`} className="settings-row__label">
          {label}
        </span>
        {desc && (
          <span id={`${id}-desc`} className="settings-row__desc">
            {desc}
          </span>
        )}
      </span>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={`${id}-label`}
        aria-describedby={desc ? `${id}-desc` : undefined}
      />
    </label>
  )
}
