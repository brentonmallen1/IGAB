import { fundableCategorySections, groupedCategorySections } from '../../../utils/categoryPickers'
import { useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import { useBudgetMonth, useMoveHistory, useMoveMoney } from '../../../api/budgets'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { CategoryCombobox } from '../../common/CategoryCombobox/CategoryCombobox'
import { useFormatters } from '../../../hooks/useFormatters'
import { useCategoryAvailable } from '../../../hooks/useCategoryAvailable'
import { useCategoryLabels } from '../../../hooks/useCategoryLabels'
import { moveEndpointName } from '../../../utils/categoryLabels'
import { AmountInput } from '../../common/AmountInput/AmountInput'
import { expressionToCents, toAmountInput } from '../../../utils/amountExpression'
import type { Category } from '../../../types'
import type { ReactNode } from 'react'
import { Button, Field } from '../../ui'
import './MoveMoneyPopover.css'

const TBA = '__tba__'

interface Props {
  budgetId: string
  month: string
  category: Category
  /** Current available for this category (negative = overspent) */
  available: number
  /** What the amount box opens at, where the whole balance is the wrong
   *  offer. A card's envelope is the case: it is holding money for a bill, so
   *  the useful default is the part of it no debt needs, not all of it.
   *  Presentation only — the move itself is unchanged, which is why this is a
   *  prop here rather than a second form somewhere else. */
  prefill?: number
  /** Stated under the amount box: what taking this money out will do. Shown
   *  where the consequence is not obvious from the row the user is looking
   *  at. */
  footnote?: ReactNode
  /** The most that may leave. A card's envelope has one — what it holds —
   *  because below zero there is no money, only a deficit the row then has
   *  to explain (`moved_out`). Ordinary envelopes pass none: overdrawing one
   *  is a real, visible choice the budget page already shows in red. */
  ceiling?: number
  /** Called after a successful move (and only then) */
  onClose: () => void
}

/**
 * The core envelope action: cover an overspent category from another envelope
 * (or Ready to Assign), or move surplus out of this one. Rendered inside the
 * desktop popover and the mobile bottom sheet.
 */
export function MoveMoneyForm({
  budgetId,
  month,
  category,
  available,
  prefill,
  footnote,
  ceiling,
  onClose,
}: Props) {
  const { formatMoney } = useFormatters()
  // Every envelope's Available, and Ready to Assign, for the month the move
  // is made in — what there is to take from, or what the money joins.
  const { hintOf, readyToAssignHint } = useCategoryAvailable(budgetId, month)
  const isCover = available < 0
  const { data: categories = [] } = useCategories(budgetId)
  const { data: groups = [] } = useCategoryGroups(budgetId)
  const { data: budgetMonth } = useBudgetMonth(budgetId, month)
  const moveMoney = useMoveMoney(budgetId)
  const { data: history = [] } = useMoveHistory(budgetId, month, true)

  const [otherId, setOtherId] = useState<string>(TBA)
  const [amount, setAmount] = useState(() => toAmountInput(prefill ?? available))
  const [error, setError] = useState<string | null>(null)

  const others = categories.filter((c) => c.id !== category.id)
  // Moving out may fund a card. Covering takes money away, and a card's
  // set-aside is spoken for, so it is not offered as a source.
  const groupedOthers = isCover
    ? groupedCategorySections(
        others.filter((c) => c.is_assignable),
        groups
      )
    : fundableCategorySections(others, groups, budgetMonth?.cards ?? [])
  const categoryLabels = useCategoryLabels(budgetId)
  const nameOf = (id: string | null) => moveEndpointName(id, categoryLabels)

  const categoryMoves = history
    .filter((m) => m.from_category_id === category.id || m.to_category_id === category.id)
    .slice(0, 4)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // The same parser the box evaluates with, so an expression the user
    // never blurred out of ("40 + 20", then Enter) commits as the number it
    // shows. `toCents` was parseFloat underneath and read "1,250" as 1.
    const cents = expressionToCents(amount)
    if (isNaN(cents)) {
      setError('That isn’t an amount — digits, or a sum like 40 + 20.')
      return
    }
    if (cents <= 0) {
      setError('Enter an amount greater than zero')
      return
    }
    if (ceiling !== undefined && !isCover && cents / 100 > ceiling) {
      setError(
        `${category.name} holds ${formatMoney(ceiling)}. Moving more would leave it below zero — ` +
          `there is no money there, only a deficit.`
      )
      return
    }
    setError(null)
    const other = otherId === TBA ? null : otherId
    try {
      await moveMoney.mutateAsync({
        from_category_id: isCover ? other : category.id,
        to_category_id: isCover ? category.id : other,
        amount: cents / 100,
        month,
      })
      onClose()
    } catch (err: unknown) {
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(detail ?? 'Move failed')
    }
  }

  return (
    <>
      <div className="move-money-popover__title">
        <ArrowRightLeft size={13} />
        {isCover
          ? `Cover ${formatMoney(Math.abs(available))} overspent in ${category.name}`
          : `Move money out of ${category.name}`}
      </div>

      <form className="move-money-popover__form" onSubmit={handleSubmit}>
        <Field label={isCover ? 'From' : 'To'}>
          <CategoryCombobox
            value={otherId}
            onChange={(id) => setOtherId(id ?? TBA)}
            groups={groupedOthers}
            hintOf={hintOf}
            topOptions={[{ id: TBA, label: 'Ready to Assign', ...readyToAssignHint }]}
            sheetTitle={isCover ? 'Cover from' : 'Move to'}
            aria-label={isCover ? 'Cover from' : 'Move to'}
          />
        </Field>
        <Field label="Amount">
          <AmountInput
            value={amount}
            onValueChange={setAmount}
            autoFocus
            onFocus={(e) => e.target.select()}
          />
        </Field>
        {footnote && <div className="move-money-popover__footnote">{footnote}</div>}
        <Button type="submit" variant="primary" busy={moveMoney.isPending}>
          {isCover ? 'Cover Overspending' : 'Move Money'}
        </Button>
        {error && <div className="move-money-popover__error">{error}</div>}
      </form>

      {categoryMoves.length > 0 && (
        <div className="move-money-popover__history">
          <div className="move-money-popover__history-title">Moves this month</div>
          <ul>
            {categoryMoves.map((m) => (
              <li key={m.id}>
                {formatMoney(Number(m.amount))} · {nameOf(m.from_category_id)} →{' '}
                {nameOf(m.to_category_id)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
