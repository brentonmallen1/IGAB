import type { ExternalDraft } from './pickerChoice'
import { CheckboxField, Field, Input } from '../ui'
import { DialogSection } from '../common/Dialog/DialogLayout'

/** The picker's Kept elsewhere section: money outside IGAB, said once. */
export function PickerKeptElsewhere({
  draft,
  onChange,
  amountError,
}: {
  draft: ExternalDraft
  onChange: (draft: ExternalDraft) => void
  /** Set when the typed amount does not parse — it blocks Save. */
  amountError: string | null
}) {
  return (
    <DialogSection title="Kept elsewhere">
      <CheckboxField
        label="I keep some of it somewhere IGAB doesn’t track"
        checked={draft.declared}
        onCheckedChange={(declared) => onChange({ ...draft, declared })}
      />
      {draft.declared && (
        <div className="dialog-form__row">
          <Field label="Amount (optional)" error={amountError}>
            <Input
              type="text"
              inputMode="decimal"
              value={draft.amount}
              onChange={(e) => onChange({ ...draft, amount: e.target.value })}
              placeholder="Blank if you’d rather not say"
            />
          </Field>
          <Field label="Note (optional)">
            <Input
              type="text"
              value={draft.note}
              onChange={(e) => onChange({ ...draft, note: e.target.value })}
              placeholder="e.g. credit union"
            />
          </Field>
        </div>
      )}
    </DialogSection>
  )
}
