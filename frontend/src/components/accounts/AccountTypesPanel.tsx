import { useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import toast from 'react-hot-toast'
import {
  useAccountTypes,
  useCreateAccountType,
  useDeleteAccountType,
  useUpdateAccountType,
  type AccountTypeInfo,
} from '../../api/accountTypes'
import { apiErrorMessage } from '../../api/client'
import { confirmAsync } from '../../stores/confirmStore'
import { Button, CheckboxField, Field, IconButton, Input, Select } from '../ui'
import './AccountTypesPanel.css'

interface Props {
  budgetId: string
}

/** Manage this budget's account types: built-ins are shown read-only; custom
 * types can be added, edited, and deleted (while unused). */
export function AccountTypesPanel({ budgetId }: Props) {
  const { data: types = [] } = useAccountTypes(budgetId)
  const createType = useCreateAccountType(budgetId)
  const updateType = useUpdateAccountType(budgetId)
  const deleteType = useDeleteAccountType(budgetId)

  // null = closed, 'new' = add form, otherwise the id being edited
  const [formTarget, setFormTarget] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [classification, setClassification] = useState<'asset' | 'liability'>('asset')
  const [defaultOnBudget, setDefaultOnBudget] = useState(false)
  const [defaultCountsAsSavings, setDefaultCountsAsSavings] = useState(true)
  const [description, setDescription] = useState('')

  function openForm(target: AccountTypeInfo | 'new') {
    if (target === 'new') {
      setFormTarget('new')
      setLabel('')
      setClassification('asset')
      setDefaultOnBudget(false)
      setDefaultCountsAsSavings(true)
      setDescription('')
    } else {
      setFormTarget(target.id)
      setLabel(target.label)
      setClassification(target.classification)
      setDefaultOnBudget(target.default_on_budget)
      setDefaultCountsAsSavings(target.default_counts_as_savings)
      setDescription(target.description ?? '')
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!label.trim() || !formTarget) return
    const payload = {
      label: label.trim(),
      classification,
      default_on_budget: defaultOnBudget,
      default_counts_as_savings: defaultCountsAsSavings,
      description: description.trim() || null,
    }
    try {
      if (formTarget === 'new') {
        await createType.mutateAsync(payload)
      } else {
        await updateType.mutateAsync({ id: formTarget, ...payload })
      }
      setFormTarget(null)
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Failed to save account type'))
    }
  }

  async function handleDelete(t: AccountTypeInfo) {
    const ok = await confirmAsync({
      title: `Delete account type "${t.label}"?`,
      message: 'Only types with no accounts can be deleted.',
      confirmLabel: 'Delete type',
      destructive: true,
    })
    if (!ok) return
    try {
      await deleteType.mutateAsync(t.id)
    } catch (err: unknown) {
      toast.error(apiErrorMessage(err, 'Failed to delete account type'))
    }
  }

  const pending = createType.isPending || updateType.isPending

  return (
    <div className="acct-types surface">
      <div className="acct-types__header">
        <div>
          <div className="acct-types__title">Account Types</div>
          <div className="acct-types__hint">
            A type decides whether an account counts as an asset or a liability, and whether new
            accounts of that type start on budget. Built-in types can't be changed. For accounts
            kept <em>off</em> budget, these answers also decide how money you move there is read:
            toward a liability it counts as paying down debt; into an asset it counts as saving when
            the account counts as savings, and otherwise as spending — a car, a house.
          </div>
        </div>
        <Button
          size="sm"
          className="acct-types__add-btn"
          onClick={() => openForm('new')}
          disabled={formTarget === 'new'}
        >
          <Plus aria-hidden />
          New type
        </Button>
      </div>

      <div className="acct-types__list">
        {types.map((t) => (
          <div key={t.id} className="acct-types__row">
            <span className="acct-types__label" title={t.description ?? undefined}>
              {t.label}
            </span>
            <span className={`acct-types__chip acct-types__chip--${t.classification}`}>
              {t.classification}
            </span>
            <span className="acct-types__chip">
              {t.default_on_budget ? 'on budget' : 'off budget'}
            </span>
            {t.is_system ? (
              <span className="acct-types__system">built-in</span>
            ) : (
              <span className="acct-types__actions">
                <IconButton
                  size="sm"
                  onClick={() => openForm(t)}
                  label={`Edit ${t.label}`}
                  icon={<Pencil />}
                />
                <IconButton
                  variant="remove"
                  size="sm"
                  onClick={() => handleDelete(t)}
                  disabled={deleteType.isPending}
                  label={`Delete ${t.label}`}
                  icon={<Trash2 />}
                />
              </span>
            )}
          </div>
        ))}
      </div>

      {formTarget !== null && (
        <form className="acct-types__form" onSubmit={handleSubmit}>
          <div className="acct-types__form-row">
            <Field label="Name" className="acct-types__form-field">
              <Input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Pension"
                maxLength={50}
                required
                autoFocus
              />
            </Field>
            <Field
              label="Kind"
              className="acct-types__form-field"
              hint="Off budget, a liability makes incoming money count as paying down debt, and an asset makes it count as saving if the account counts as savings. On budget, this only affects net worth."
            >
              <Select
                value={classification}
                onChange={(e) => setClassification(e.target.value as 'asset' | 'liability')}
              >
                <option value="asset">Asset (you own it)</option>
                <option value="liability">Liability (you owe it)</option>
              </Select>
            </Field>
          </div>
          <CheckboxField
            label="On budget by default"
            checked={defaultOnBudget}
            onCheckedChange={setDefaultOnBudget}
          />
          {classification === 'asset' && (
            <CheckboxField
              label="Counts as savings by default"
              checked={defaultCountsAsSavings}
              onCheckedChange={setDefaultCountsAsSavings}
            />
          )}
          <Field label="Description" hint="Optional. Shown wherever this type is offered.">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="acct-types__form-actions">
            <Button onClick={() => setFormTarget(null)}>Cancel</Button>
            <Button type="submit" variant="primary" busy={pending} disabled={!label.trim()}>
              {formTarget === 'new' ? 'Create type' : 'Save'}
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
