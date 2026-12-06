import { useState } from 'react'
import { useUpsertTarget, useDeleteTarget } from '../../api/targets'
import type { CategoryTarget } from '../../types'
import { TARGET_TYPES, WEEKDAYS, buildTargetPayload, targetTakesLimit } from './targetForm'
import { TargetSuggestionChips } from './TargetSuggestionChips'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { MAX_FUNDING_DAY } from '../../utils/targets'
import { Button, Field, Input, Select } from '../ui'

/** The form scrolls; its submit button is in the pinned footer, joined by id. */
const FORM_ID = 'target-editor-form'

interface Props {
  categoryId: string
  categoryName: string
  existing: CategoryTarget | null
  onClose: () => void
}

export function TargetEditor({ categoryId, categoryName, existing, onClose }: Props) {
  const [targetType, setTargetType] = useState(existing?.target_type ?? 'monthly_funding')
  const [amount, setAmount] = useState(existing ? String(existing.target_amount) : '')
  const [targetDate, setTargetDate] = useState(existing?.target_date ?? '')
  const [weekday, setWeekday] = useState(existing?.weekday != null ? String(existing.weekday) : '')
  const [checkAfterDay, setCheckAfterDay] = useState(
    existing?.check_after_day != null ? String(existing.check_after_day) : ''
  )
  const [limit, setLimit] = useState(
    existing?.target_limit != null ? String(existing.target_limit) : ''
  )
  const [error, setError] = useState<string | null>(null)

  const upsert = useUpsertTarget(categoryId)
  const del = useDeleteTarget(categoryId)
  const help = TARGET_TYPES.find((t) => t.value === targetType)?.help
  const isPending = upsert.isPending || del.isPending

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const result = buildTargetPayload({
      targetType,
      amount,
      targetDate,
      weekday,
      checkAfterDay,
      limit,
    })
    if (!result.ok) {
      setError(result.error)
      return
    }
    setError(null)
    await upsert.mutateAsync(result.payload)
    onClose()
  }

  async function handleDelete() {
    await del.mutateAsync()
    onClose()
  }

  return (
    <Dialog
      title={`Target: ${categoryName}`}
      onClose={onClose}
      historyKey="target-editor"
      width="lg"
      footer={
        <div className="dialog-actions">
          {existing && (
            <Button variant="danger" onClick={handleDelete} disabled={isPending}>
              Remove
            </Button>
          )}
          {error && (
            <span className="dialog-form__error" role="alert">
              {error}
            </span>
          )}
          <div className="dialog-actions__end">
            <Button onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            <Button
              busy={upsert.isPending}
              type="submit"
              form={FORM_ID}
              variant="primary"
              disabled={del.isPending}
            >
              Save
            </Button>
          </div>
        </div>
      }
    >
      {/* noValidate: buildTargetPayload is the validation, and its message
          belongs in the footer — a browser bubble on `required` pre-empted it. */}
      <form id={FORM_ID} onSubmit={handleSubmit} className="dialog-form" noValidate>
        {/* What the target is — its kind, amount and day — is the main
            column; the two optional rules that refine it sit beside it. */}
        <DialogColumns
          aside={
            <DialogSection title="Options" description="Optional. Left empty, the defaults apply.">
              {targetTakesLimit(targetType) && (
                <Field
                  label="Stop at (optional)"
                  hint="Fill until the envelope holds this much. While it does, it counts as funded."
                >
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                    placeholder="No limit"
                  />
                </Field>
              )}

              <Field
                label="Check after day (optional)"
                hint="Until this day of the month an unmet target reads pending, not underfunded."
              >
                <Input
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max={MAX_FUNDING_DAY}
                  step="1"
                  value={checkAfterDay}
                  onChange={(e) => setCheckAfterDay(e.target.value)}
                  placeholder="Budget's funding day"
                />
              </Field>
            </DialogSection>
          }
        >
          <DialogSection title="Funding">
            <Field label="Type" hint={help}>
              <Select value={targetType} onChange={(e) => setTargetType(e.target.value)}>
                {TARGET_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Amount">
              <Input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>

            <TargetSuggestionChips
              categoryId={categoryId}
              targetType={targetType}
              onPick={(field, value) => (field === 'limit' ? setLimit(value) : setAmount(value))}
            />

            {targetType === 'weekly_funding' && (
              <Field label="Every">
                <Select value={weekday} onChange={(e) => setWeekday(e.target.value)}>
                  <option value="">Pick a day…</option>
                  {WEEKDAYS.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </Field>
            )}

            {targetType === 'savings_balance' && (
              <Field label="By (optional)">
                <Input
                  type="date"
                  value={targetDate}
                  onChange={(e) => setTargetDate(e.target.value)}
                />
              </Field>
            )}
          </DialogSection>
        </DialogColumns>
      </form>
    </Dialog>
  )
}
