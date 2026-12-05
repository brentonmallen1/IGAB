import { HelpCircle } from 'lucide-react'
import { Field, IconButton, Select } from '../ui'

interface Props {
  value: string
  options: readonly { key: string; label: string }[]
  onChange: (key: string) => void
  onHelp: () => void
}

/** The account-type select with its "what do these mean?" button, for the New
 *  Account and Account Settings forms. The button is the Field's action, so
 *  it is not part of the select's name. What a type change resets is the
 *  caller's: a new account takes the type's on-budget default, an existing
 *  one keeps its own. */
export function AccountTypeField({ value, options, onChange, onHelp }: Props) {
  return (
    <Field
      label="Type"
      action={
        <IconButton
          size="sm"
          label="What do account types mean?"
          icon={<HelpCircle />}
          onClick={onHelp}
        />
      }
    >
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((t) => (
          <option key={t.key} value={t.key}>
            {t.label}
          </option>
        ))}
      </Select>
    </Field>
  )
}
