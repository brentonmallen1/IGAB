import { sumBalances } from '../budgetTotals'
import { BalanceBreakdownRows } from './BalanceBreakdownRows'
import { useState } from 'react'
import { ChevronDown, Clock, Zap } from 'lucide-react'
import { useBudgetMonth } from '../../../api/budgets'
import { useCategoryHistoryBatch } from '../../../api/categoryHistory'
import { useTargetsByBudget } from '../../../api/targets'
import { useDeleteTarget } from '../../../api/targets'
import { useAppStore } from '../../../stores/appStore'
import { useFormatters } from '../../../hooks/useFormatters'
import { today } from '../../../utils/dates'
import { describeTarget } from '../../../utils/targets'
import { TargetEditor } from '../TargetEditor'
import type { Category, CategoryTarget } from '../../../types'
import { autoAssignCategoryIds } from './autoAssignActions'
import { useAutoAssignActions } from './useAutoAssignActions'
import { Button } from '../../ui'

interface Props {
  budgetId: string
  categories: Category[]
}

function PastTargetRow({
  target,
  categoryName,
  onEdit,
  formatMoney,
  formatDate,
}: {
  target: CategoryTarget
  categoryName: string
  onEdit: () => void
  formatMoney: (amount: number) => string
  formatDate: (dateStr: string) => string
}) {
  const deleteTarget = useDeleteTarget(target.category_id)
  return (
    <div className="past-target-row">
      <div className="past-target-row__info">
        <span className="past-target-row__name">{categoryName}</span>
        <span className="past-target-row__meta">
          {describeTarget(target, formatMoney)} ·{' '}
          {target.target_date ? formatDate(target.target_date) : ''}
        </span>
      </div>
      <div className="past-target-row__actions">
        <Button size="sm" onClick={onEdit} title="Edit target to reuse">
          Edit
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => deleteTarget.mutate()}
          title="Delete target"
        >
          Delete
        </Button>
      </div>
    </div>
  )
}

export function MonthSummary({ budgetId, categories }: Props) {
  const { formatMoney, formatDate, formatMonth, settings } = useFormatters()
  const month = useAppStore((s) => s.selectedMonth)
  const { data: budgetMonth } = useBudgetMonth(budgetId, month)
  const allCategoryIds = autoAssignCategoryIds(categories)
  const { data: histories } = useCategoryHistoryBatch(budgetId, allCategoryIds, month)
  const { data: allTargets } = useTargetsByBudget(budgetId)

  const [summaryOpen, setSummaryOpen] = useState(true)
  const [autoAssignOpen, setAutoAssignOpen] = useState(true)
  const [futureOpen, setFutureOpen] = useState(false)
  const [pastTargetsOpen, setPastTargetsOpen] = useState(false)
  const [editingTarget, setEditingTarget] = useState<{
    categoryId: string
    categoryName: string
    target: CategoryTarget
  } | null>(null)

  const todayStr = today()
  const categoryMap = new Map(categories.map((c) => [c.id, c]))

  const pastTargets = (allTargets ?? []).filter((t) => t.target_date && t.target_date < todayStr)

  // Get just the month name from the full month string
  const monthLabel = formatMonth(month).split(' ')[settings.dateFormat === 'ymd' ? 1 : 0]

  // All four figures from one set of balances. This used to subtract the
  // server's total_assigned/total_activity from a client-summed available, so
  // anything the server leaves out of those totals but includes in
  // category_balances — system groups, hidden categories, credit-card payment
  // categories — landed entirely in "left over".
  const monthTotals = sumBalances(budgetMonth?.category_balances ?? [])

  const {
    rows: autoActions,
    press,
    isPending,
    dialog: targetCoverDialog,
  } = useAutoAssignActions(
    budgetId,
    month,
    allCategoryIds,
    histories,
    budgetMonth?.category_balances
  )

  const isDisabled = isPending || allCategoryIds.length === 0

  return (
    <div className="month-summary">
      {/* Monthly Summary */}
      <div className="month-summary__section">
        {/* Each section's heading folds it open: the heading is the row. */}
        <button
          className="month-summary__section-header"
          data-raw-control="row"
          onClick={() => setSummaryOpen((v) => !v)}
        >
          <span>{monthLabel}'s Summary</span>
          <ChevronDown
            size={14}
            className={`month-summary__chevron ${summaryOpen ? 'month-summary__chevron--open' : ''}`}
          />
        </button>
        {summaryOpen && (
          <div className="month-summary__section-body">
            <div className="inspector-breakdown">
              <BalanceBreakdownRows
                totals={monthTotals}
                labels={{
                  leftOver: 'Left Over from Last Month',
                  assigned: `Assigned in ${monthLabel}`,
                  activity: 'Activity',
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Auto-Assign */}
      <div className="month-summary__section">
        <button
          className="month-summary__section-header"
          data-raw-control="row"
          onClick={() => setAutoAssignOpen((v) => !v)}
        >
          <span className="month-summary__section-header-icon">
            <Zap size={13} />
            Auto-Assign
          </span>
          <ChevronDown
            size={14}
            className={`month-summary__chevron ${autoAssignOpen ? 'month-summary__chevron--open' : ''}`}
          />
        </button>
        {autoAssignOpen && (
          <div className="month-summary__section-body">
            <div className="inspector-autoassign">
              {autoActions.map((row) => (
                <Button
                  key={row.label}
                  variant="ghost"
                  size="sm"
                  className="inspector-autoassign__btn"
                  onClick={() => press(row)}
                  disabled={isDisabled}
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
                onClick={() => press({ action: 'reset' })}
                disabled={isDisabled}
              >
                <span>Reset Assigned Amounts</span>
                <span className="tabular">{formatMoney(0)}</span>
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Assigned in Future Months */}
      <div className="month-summary__section">
        <button
          className="month-summary__section-header"
          data-raw-control="row"
          onClick={() => setFutureOpen((v) => !v)}
        >
          <span>Assigned in Future Months</span>
          <div className="month-summary__section-header-right">
            <span className="tabular month-summary__future-amount">{formatMoney(0)}</span>
            <ChevronDown
              size={14}
              className={`month-summary__chevron ${futureOpen ? 'month-summary__chevron--open' : ''}`}
            />
          </div>
        </button>
      </div>

      {/* Past Targets */}
      {pastTargets.length > 0 && (
        <div className="month-summary__section">
          <button
            className="month-summary__section-header"
            data-raw-control="row"
            onClick={() => setPastTargetsOpen((v) => !v)}
          >
            <span className="month-summary__section-header-icon">
              <Clock size={13} />
              Past Targets
            </span>
            <div className="month-summary__section-header-right">
              <span className="month-summary__past-count">{pastTargets.length}</span>
              <ChevronDown
                size={14}
                className={`month-summary__chevron ${pastTargetsOpen ? 'month-summary__chevron--open' : ''}`}
              />
            </div>
          </button>
          {pastTargetsOpen && (
            <div className="month-summary__section-body">
              {pastTargets.map((t) => {
                const cat = categoryMap.get(t.category_id)
                if (!cat) return null
                return (
                  <PastTargetRow
                    key={t.id}
                    target={t}
                    categoryName={cat.name}
                    onEdit={() =>
                      setEditingTarget({ categoryId: cat.id, categoryName: cat.name, target: t })
                    }
                    formatMoney={formatMoney}
                    formatDate={formatDate}
                  />
                )
              })}
            </div>
          )}
        </div>
      )}

      {editingTarget && (
        <TargetEditor
          categoryId={editingTarget.categoryId}
          categoryName={editingTarget.categoryName}
          existing={editingTarget.target}
          onClose={() => setEditingTarget(null)}
        />
      )}
      {targetCoverDialog}
    </div>
  )
}
