import { Zap } from 'lucide-react'
import { useCategoryHistoryBatch } from '../../../api/categoryHistory'
import { useAppStore } from '../../../stores/appStore'
import { useFormatters } from '../../../hooks/useFormatters'
import { useBudgetMonth } from '../../../api/budgets'
import { useAutoAssignActions } from './useAutoAssignActions'
import { Button } from '../../ui'

interface Props {
  categoryIds: string[]
  budgetId: string
}

export function AutoAssignSection({ categoryIds, budgetId }: Props) {
  const { formatMoney } = useFormatters()
  const month = useAppStore((s) => s.selectedMonth)
  const { data: histories } = useCategoryHistoryBatch(budgetId, categoryIds, month)
  const { data: budgetMonth } = useBudgetMonth(budgetId, month)
  const {
    rows: actions,
    press: handleAction,
    isPending,
    dialog,
  } = useAutoAssignActions(budgetId, month, categoryIds, histories, budgetMonth?.category_balances)

  return (
    <div className="inspector-section">
      <div className="inspector-section__header">
        <Zap size={13} />
        <span className="inspector-section__title">Auto-Assign</span>
      </div>
      <div className="inspector-autoassign">
        {actions.map((row) => (
          <Button
            key={row.label}
            variant="ghost"
            size="sm"
            className="inspector-autoassign__btn"
            onClick={() => handleAction(row)}
            disabled={isPending}
          >
            <span>{row.label}</span>
            <span className="tabular">{formatMoney(row.value)}</span>
          </Button>
        ))}
        <div className="inspector-autoassign__divider" />
        <Button
          variant="ghost"
          size="sm"
          className="inspector-autoassign__btn"
          onClick={() => handleAction({ action: 'reset' })}
          disabled={isPending}
        >
          <span>Reset Assigned Amount</span>
          <span className="tabular">{formatMoney(0)}</span>
        </Button>
      </div>
      {dialog}
    </div>
  )
}
