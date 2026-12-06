import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useTarget, useUpsertTarget, useDeleteTarget } from '../../../api/targets'
import { useFormatters } from '../../../hooks/useFormatters'
import {
  TARGET_TYPES,
  WEEKDAYS,
  buildTargetPayload,
  targetTakesLimit,
  targetTypeLabel,
} from '../targetForm'
import { TargetSuggestionChips } from '../TargetSuggestionChips'
import { MAX_FUNDING_DAY, describeTarget } from '../../../utils/targets'
import { Button, Field, IconButton, Input, Select } from '../../ui'

interface Props {
  categoryId: string
}

export function TargetSection({ categoryId }: Props) {
  const { formatMoney, formatDate } = useFormatters()
  const [isEditing, setIsEditing] = useState(false)
  const [targetType, setTargetType] = useState('monthly_funding')
  const [amount, setAmount] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [weekday, setWeekday] = useState('')
  const [checkAfterDay, setCheckAfterDay] = useState('')
  const [limit, setLimit] = useState('')
  const [error, setError] = useState<string | null>(null)

  const { data: target } = useTarget(categoryId)
  const upsert = useUpsertTarget(categoryId)
  const del = useDeleteTarget(categoryId)

  function startEdit() {
    setTargetType(target?.target_type ?? 'monthly_funding')
    setAmount(target ? String(target.target_amount) : '')
    setTargetDate(target?.target_date ?? '')
    setWeekday(target?.weekday != null ? String(target.weekday) : '')
    setCheckAfterDay(target?.check_after_day != null ? String(target.check_after_day) : '')
    setLimit(target?.target_limit != null ? String(target.target_limit) : '')
    setIsEditing(true)
  }

  async function handleSave(e: React.FormEvent) {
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
    setIsEditing(false)
  }

  async function handleDelete() {
    await del.mutateAsync()
    setIsEditing(false)
  }

  if (isEditing) {
    return (
      <div className="inspector-section">
        <div className="inspector-section__title">Target</div>
        <form onSubmit={handleSave} className="inspector-target-form">
          <Field label="Type">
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
              step="0.01"
              min="0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              required
            />
          </Field>
          <TargetSuggestionChips
            categoryId={categoryId}
            targetType={targetType}
            onPick={(field, value) => (field === 'limit' ? setLimit(value) : setAmount(value))}
          />
          {targetType === 'weekly_funding' && (
            <Field label="Every">
              <Select value={weekday} onChange={(e) => setWeekday(e.target.value)} required>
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
          {targetTakesLimit(targetType) && (
            <Field label="Stop at">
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
          <Field label="Check after day">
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
          {error && (
            <div className="inspector-error" role="alert">
              {error}
            </div>
          )}
          <div className="inspector-target-form__actions">
            <Button type="submit" variant="primary" busy={upsert.isPending}>
              Save
            </Button>
            {target && (
              <Button variant="danger" onClick={handleDelete} busy={del.isPending}>
                Remove
              </Button>
            )}
            <Button onClick={() => setIsEditing(false)}>Cancel</Button>
          </div>
        </form>
      </div>
    )
  }

  return (
    <div className="inspector-section">
      <div className="inspector-section__header">
        <span className="inspector-section__title">Target</span>
        {target && (
          <div className="inspector-section__actions">
            <IconButton size="sm" onClick={startEdit} label="Edit target" icon={<Pencil />} />
            <IconButton
              size="sm"
              variant="remove"
              onClick={handleDelete}
              label="Remove target"
              icon={<Trash2 />}
            />
          </div>
        )}
      </div>
      {target ? (
        <div className="inspector-target-display">
          <div className="inspector-target-display__type">
            {targetTypeLabel(target.target_type)}
            {target.target_type === 'weekly_funding' && target.weekday != null
              ? ` · every ${WEEKDAYS[target.weekday]?.label ?? ''}`
              : ''}
          </div>
          <div className="inspector-target-display__amount">
            {describeTarget(target, formatMoney)}
          </div>
          {target.target_date && (
            <div className="inspector-target-display__date">
              By {formatDate(target.target_date)}
            </div>
          )}
          {target.check_after_day != null && (
            <div className="inspector-target-display__date">
              Checked after day {target.check_after_day}
            </div>
          )}
        </div>
      ) : (
        <Button variant="ghost" size="sm" className="inspector-create-btn" onClick={startEdit}>
          <Plus aria-hidden /> Create Target
        </Button>
      )}
    </div>
  )
}
