import { parseAmountInput } from '../../utils/money'
import { toAmountInput } from '../../utils/amountExpression'
import { groupedCategorySections } from '../../utils/categoryPickers'
import { useState } from 'react'
import { useCategories, useCategoryGroups } from '../../api/categories'
import { useAccounts } from '../../api/accounts'
import {
  useCreateScheduledTransaction,
  useUpdateScheduledTransaction,
  useDeleteScheduledTransaction,
  type ScheduledTransactionCreate,
  type ScheduledTransactionUpdate,
} from '../../api/scheduledTransactions'
import { today } from '../../utils/dates'
import { FREQUENCIES } from '../../utils/schedule'
import type { ScheduledTransaction } from '../../types'
import { Dialog } from '../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../common/Dialog/DialogLayout'
import { GroupedCategoryOptions } from '../common/GroupedCategoryOptions/GroupedCategoryOptions'
import { confirmAsync } from '../../stores/confirmStore'
import { apiErrorMessage } from '../../api/client'
import { Button, Field, Input, Select } from '../ui'

/** The form lives in the scroll region; its submit button lives in the pinned
 *  footer, and `form=` is what joins them. */
const FORM_ID = 'sched-editor-form'

interface InitialValues {
  account_id?: string
  amount?: number
  category_id?: string
  memo?: string
}

interface Props {
  budgetId: string
  existing: ScheduledTransaction | null
  initial?: InitialValues
  onClose: () => void
}

export function ScheduledTransactionEditor({ budgetId, existing, initial, onClose }: Props) {
  const { data: accounts = [] } = useAccounts(budgetId)
  const { data: categories = [] } = useCategories(budgetId)
  const { data: categoryGroups = [] } = useCategoryGroups(budgetId)

  const create = useCreateScheduledTransaction(budgetId)
  const update = useUpdateScheduledTransaction(budgetId)
  const del = useDeleteScheduledTransaction(budgetId)

  const [accountId, setAccountId] = useState(existing?.account_id ?? initial?.account_id ?? '')
  const [amount, setAmount] = useState(
    existing ? toAmountInput(existing.amount) : initial?.amount ? toAmountInput(initial.amount) : ''
  )
  const [isOutflow, setIsOutflow] = useState(
    existing ? existing.amount < 0 : initial?.amount !== undefined ? initial.amount < 0 : true
  )
  const [frequency, setFrequency] = useState(existing?.frequency ?? 'monthly')
  const [startDate, setStartDate] = useState(existing?.start_date ?? today())
  const [endDate, setEndDate] = useState(existing?.end_date ?? '')
  const [secondDay, setSecondDay] = useState(
    existing?.second_day_of_month != null ? String(existing.second_day_of_month) : ''
  )
  // A schedule is a transfer or it files into a category; both is what the
  // register allows for a transfer to a tracking account, so the picker
  // clears the category when a transfer target is chosen but does not
  // forbid re-adding one.
  const [transferTo, setTransferTo] = useState(existing?.transfer_account_id ?? '')
  const [categoryId, setCategoryId] = useState(existing?.category_id ?? initial?.category_id ?? '')
  const [memo, setMemo] = useState(existing?.memo ?? initial?.memo ?? '')
  const [reminderDays, setReminderDays] = useState(String(existing?.days_before_reminder ?? 3))
  const [error, setError] = useState<string | null>(null)

  // Was `!is_archived` alone, which offered credit-card payment categories that
  // no other surface does.
  const groupedCategories = groupedCategorySections(
    categories.filter((c) => c.is_categorizable),
    categoryGroups
  )
  const transferTargets = accounts.filter((a) => a.id !== accountId)
  const isTwiceMonthly = frequency === 'twice_monthly'
  const isOnce = frequency === 'once'

  const isPending = create.isPending || update.isPending

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // Checked here rather than by `required`: the browser's bubble points at
    // a field the footer's button is not beside, and says nothing on a phone.
    if (!accountId) {
      setError('Choose the account this schedule posts to.')
      return
    }
    // Was `parseFloat(amount) || 0`, which scheduled a recurring $0.00
    // transaction whenever the amount could not be read — including every
    // "1.234,56" on a decimal-comma locale that utils/money supports.
    const numAmount = parseAmountInput(amount)
    if (isNaN(numAmount) || numAmount <= 0) {
      setError('Enter an amount.')
      return
    }
    if (!startDate) {
      setError(isOnce ? 'Enter the date.' : 'Enter the start date.')
      return
    }
    const secondDayNum = isTwiceMonthly ? Number(secondDay) : null
    if (isTwiceMonthly && (!secondDay || !Number.isInteger(secondDayNum) || secondDayNum! < 1)) {
      setError('Enter the second day of the month (1–31).')
      return
    }
    const reminder = Number(reminderDays)
    if (!Number.isInteger(reminder) || reminder < 0) {
      setError('Reminder days must be a whole number.')
      return
    }
    setError(null)
    const finalAmount = isOutflow ? -numAmount : numAmount
    try {
      if (existing) {
        // null, not undefined: the PATCH treats an omitted field as untouched
        // and an explicit null as "clear it".
        const payload: ScheduledTransactionUpdate & { id: string } = {
          id: existing.id,
          account_id: accountId,
          amount: finalAmount,
          frequency,
          start_date: startDate,
          end_date: isOnce ? null : endDate || null,
          second_day_of_month: isTwiceMonthly ? secondDayNum : null,
          transfer_account_id: transferTo || null,
          category_id: categoryId || null,
          memo: memo || null,
          days_before_reminder: reminder,
        }
        await update.mutateAsync(payload)
      } else {
        const payload: ScheduledTransactionCreate = {
          account_id: accountId,
          amount: finalAmount,
          frequency,
          start_date: startDate,
          end_date: !isOnce && endDate ? endDate : undefined,
          second_day_of_month: isTwiceMonthly ? (secondDayNum ?? undefined) : undefined,
          transfer_account_id: transferTo || undefined,
          category_id: categoryId || undefined,
          memo: memo || undefined,
          days_before_reminder: reminder,
        }
        await create.mutateAsync(payload)
      }
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not save the schedule'))
    }
  }

  async function handleDelete() {
    if (!existing) return
    const ok = await confirmAsync({
      title: 'Delete this scheduled transaction?',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    await del.mutateAsync(existing.id)
    onClose()
  }

  return (
    <Dialog
      title={existing ? 'Edit scheduled transaction' : 'New scheduled transaction'}
      onClose={onClose}
      historyKey="scheduled-editor"
      width="lg"
      footer={
        <div className="dialog-actions">
          {existing && (
            <Button variant="danger" onClick={handleDelete}>
              Delete
            </Button>
          )}
          {error && (
            <span className="dialog-form__error" role="alert">
              {error}
            </span>
          )}
          <div className="dialog-actions__end">
            <Button onClick={onClose}>Cancel</Button>
            {/* The footer is pinned outside the form, so the submit button
                reaches it by id rather than by containment. */}
            <Button busy={isPending} type="submit" form={FORM_ID} variant="primary">
              {existing ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      }
    >
      <form id={FORM_ID} className="dialog-form" onSubmit={handleSubmit} noValidate>
        <DialogColumns
          aside={
            <>
              <DialogSection title="When" description="How often it posts, and from when.">
                <div className="dialog-form__row">
                  <Field label="Frequency">
                    <Select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                      {FREQUENCIES.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={isOnce ? 'Date' : 'Start date'}>
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </Field>
                </div>

                {isTwiceMonthly && (
                  <Field label="Second day of the month">
                    <Input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="31"
                      step="1"
                      value={secondDay}
                      onChange={(e) => setSecondDay(e.target.value)}
                      placeholder="e.g. 15 — the first is the start date's day"
                    />
                  </Field>
                )}

                {!isOnce && (
                  <Field label="End date">
                    <Input
                      type="date"
                      value={endDate}
                      min={startDate}
                      onChange={(e) => setEndDate(e.target.value)}
                    />
                  </Field>
                )}
              </DialogSection>

              <DialogSection title="Reminder">
                <Field label="Remind days before">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    step="1"
                    value={reminderDays}
                    onChange={(e) => setReminderDays(e.target.value)}
                  />
                </Field>
              </DialogSection>
            </>
          }
        >
          <DialogSection title="Transaction" description="What posts each time.">
            <Field label="Account">
              <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Select account…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>

            <div className="dialog-form__row">
              <Field label="Type">
                <Select
                  value={isOutflow ? 'out' : 'in'}
                  onChange={(e) => setIsOutflow(e.target.value === 'out')}
                >
                  <option value="out">Outflow</option>
                  <option value="in">Inflow</option>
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
            </div>

            <Field label="Transfer to">
              <Select
                value={transferTo}
                onChange={(e) => {
                  setTransferTo(e.target.value)
                  if (e.target.value) setCategoryId('')
                }}
              >
                <option value="">Not a transfer</option>
                {transferTargets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Category">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">No category</option>
                <GroupedCategoryOptions groups={groupedCategories} />
              </Select>
            </Field>

            <Field label="Memo">
              <Input
                type="text"
                value={memo}
                onChange={(e) => setMemo(e.target.value)}
                placeholder="Optional…"
              />
            </Field>
          </DialogSection>
        </DialogColumns>
      </form>
    </Dialog>
  )
}
