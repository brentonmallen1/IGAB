import { useState } from 'react'
import { useCloneBudget } from '../../api/budgetSnapshots'
import { Dialog } from '../common/Dialog/Dialog'
import { today } from '../../utils/dates'
import { Button, Field, Input, RadioGroup } from '../ui'

interface Props {
  budgetId: string
  budgetName: string
  onClose: () => void
  onCloned?: (newBudgetId: string) => void
}

/**
 * Copy a budget, whole or as a fresh start.
 *
 * The choice is what to do with the past, and it is the only choice here:
 * everything else about a copy — new ids, no bank link, the same
 * arrangement — is what a copy always is. A structure-only copy keeps each
 * account's position through one Starting Balance row, so a fresh start
 * opens on the balances you have rather than on zero.
 */
export function CloneBudgetModal({ budgetId, budgetName, onClose, onCloned }: Props) {
  const clone = useCloneBudget()
  const [name, setName] = useState(`${budgetName} copy`)
  const [structureOnly, setStructureOnly] = useState(false)
  const [asOf, setAsOf] = useState(today())
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (structureOnly && !asOf) {
      setError('Pick the day the copy starts from')
      return
    }
    setError(null)
    try {
      const result = await clone.mutateAsync({
        budgetId,
        name: name.trim() || undefined,
        structure_only: structureOnly,
        as_of: structureOnly ? asOf : undefined,
      })
      onCloned?.(result.budget_id)
      onClose()
    } catch {
      // useCloneBudget's onError has already said why, in a toast.
    }
  }

  return (
    <Dialog
      title={`Copy “${budgetName}”`}
      onClose={onClose}
      historyKey="clone-budget"
      footer={
        <div className="dialog-actions">
          {error && <span className="dialog-form__error">{error}</span>}
          <div className="dialog-actions__end">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              form="clone-budget-form"
              variant="primary"
              disabled={clone.isPending}
            >
              {clone.isPending ? 'Copying…' : 'Copy budget'}
            </Button>
          </div>
        </div>
      }
    >
      <form id="clone-budget-form" className="dialog-form" onSubmit={submit}>
        <Field
          label="Name"
          hint="A name already in use gets a number added rather than being refused."
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>

        <RadioGroup
          label="What to copy"
          value={structureOnly ? 'structure' : 'everything'}
          onValueChange={(v) => setStructureOnly(v === 'structure')}
          options={[
            {
              value: 'everything',
              label: 'Everything',
              hint: 'Transactions, assignments, schedules and history — a working duplicate to experiment in. It is not connected to your bank.',
            },
            {
              value: 'structure',
              label: 'Structure only',
              hint: 'Accounts, categories, targets, tags, payees, filters and views — the arrangement, with the register emptied. Each account opens on one Starting Balance row, so the copy starts from the balances you actually have.',
            },
          ]}
        />

        {structureOnly && (
          <Field
            label="Starting from"
            hint="Balances are taken as they stood on this day; anything after it is left behind."
          >
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        )}
      </form>
    </Dialog>
  )
}
