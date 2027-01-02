import { useFormatters } from '../../../hooks/useFormatters'
import { Button } from '../../ui'
import { useAutoAssignActions } from './useAutoAssignActions'

interface Props {
  budgetId: string
  categoryIds: string[]
}

/**
 * The inspector's Auto-Assign buttons, for the selected categories or, with
 * none selected, for all of them. The two places that draw it had a copy of
 * the list each.
 */
export function AutoAssignList({ budgetId, categoryIds }: Props) {
  const { formatMoney } = useFormatters()
  const { rows, press, isPending, dialog } = useAutoAssignActions(budgetId, categoryIds)
  const disabled = isPending || categoryIds.length === 0
  const many = categoryIds.length !== 1

  return (
    <div className="inspector-autoassign">
      {rows.map((row) => (
        <Button
          key={row.label}
          size="sm"
          className="inspector-autoassign__btn"
          onClick={() => press(row)}
          disabled={disabled}
        >
          <span>{row.label}</span>
          <span className="tabular">{formatMoney(row.value)}</span>
        </Button>
      ))}
      <div className="inspector-autoassign__divider" />
      <Button
        variant="danger"
        size="sm"
        className="inspector-autoassign__btn"
        onClick={() => press({ action: 'reset' })}
        disabled={disabled}
      >
        <span>{many ? 'Reset Assigned Amounts' : 'Reset Assigned Amount'}</span>
        <span className="tabular">{formatMoney(0)}</span>
      </Button>
      {dialog}
    </div>
  )
}
