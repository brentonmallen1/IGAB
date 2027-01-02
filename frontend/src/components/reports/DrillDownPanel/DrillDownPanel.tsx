import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { filterSupport, useReportStore, type DrillDownContext } from '../../../stores/reportStore'
import { useBudgetTransactions, type BudgetTransactionParams } from '../../../api/transactions'
import { useAccounts } from '../../../api/accounts'
import { usePayees } from '../../../api/payees'
import { useFormatters } from '../../../hooks/useFormatters'
import { transactionDisplayPayee } from '../../../utils/transferDisplay'
import { accountNameMap } from '../../../utils/accountLists'
import { useCategoryLabels } from '../../../hooks/useCategoryLabels'
import {
  categoryCellHover,
  categoryCellLabel,
  categoryCellText,
} from '../../transactions/categoryCell'
import { Tooltip } from '../../common/Tooltip/Tooltip'
import './DrillDownPanel.css'
import { Button, IconButton, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'

const PAGE_SIZE = 200
// Backend caps limit at 1000; beyond that we tell the user to narrow the window
const MAX_ROWS = 1000

interface Props {
  budgetId: string
}

/** Inline transaction list under a report, driven by reportStore.drillDown.
 * The context arrives fully resolved (ids + window), so this component only
 * fetches, resolves display names, and renders. Keyed by context so per-drill
 * state (pagination) resets on every new drill. */
export function DrillDownPanel({ budgetId }: Props) {
  const { drillDown } = useReportStore()
  if (!drillDown) return null
  return (
    <DrillDownPanelInner
      key={JSON.stringify(drillDown)}
      budgetId={budgetId}
      drillDown={drillDown}
    />
  )
}

function DrillDownPanelInner({ budgetId, drillDown }: Props & { drillDown: DrillDownContext }) {
  const { formatMoney } = useFormatters()
  const { setDrillDown, filters, activeTab } = useReportStore()
  // Only where the report itself reads the account filter. The filter is
  // shared across reports, so one picked on Where it went cut the rows under
  // an Income vs Expenses bar that had ignored it.
  const accountIds =
    filterSupport(activeTab, filters.groupBy).accounts && filters.accountIds.length > 0
      ? filters.accountIds
      : undefined
  const [limit, setLimit] = useState(PAGE_SIZE)
  const panelRef = useRef<HTMLDivElement>(null)

  // Closed included: this map only names rows. A drill-down window can
  // reach back past an account's closing, and a row whose account is missing
  // from the map renders blank — see TransactionTable for the same rule.
  const { data: accounts } = useAccounts(budgetId, { includeClosed: true })
  const categoryLabels = useCategoryLabels(budgetId)
  const { data: payees } = usePayees(budgetId)

  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [])

  const params: BudgetTransactionParams = useMemo(
    () => ({
      startDate: drillDown.startDate,
      endDate: drillDown.endDate,
      scope: drillDown.scope,
      direction: drillDown.direction,
      categoryIds: drillDown.categoryIds,
      payeeIds: drillDown.payeeIds,
      noCategory: drillDown.noCategory,
      tagIds: drillDown.tagIds,
      filterId: drillDown.filterId,
      dayOfWeek: drillDown.dayOfWeek,
      activityClasses: drillDown.activityClasses,
      necessityTier: drillDown.necessityTier,
      discretionary: drillDown.discretionary,
      dispensable: drillDown.dispensable,
      planSpent: drillDown.planSpent,
      accountIds,
      limit,
    }),
    [drillDown, accountIds, limit]
  )

  const { data, isLoading, isError } = useBudgetTransactions(budgetId, params)

  const accountName = useMemo(() => accountNameMap(accounts ?? []), [accounts])
  const onBudget = useMemo(
    () => new Set((accounts ?? []).filter((a) => a.on_budget).map((a) => a.id)),
    [accounts]
  )
  const payeeName = useMemo(() => new Map((payees ?? []).map((p) => [p.id, p.name])), [payees])

  const rows = data?.transactions ?? []
  const totalCount = data?.total_count ?? 0
  // Signed, as the rows below it are: money out is negative. Spending drills
  // list both directions now — the figures are net of refunds — so a line
  // whose refunds outweighed its purchases opens a list that nets positive,
  // and the magnitude alone read as spending under a negative bar.
  const totalAmount = Number(data?.total_amount ?? 0)
  const canLoadMore = rows.length < totalCount && limit < MAX_ROWS

  return (
    <div className="ddp surface" ref={panelRef}>
      <div className="ddp__header">
        <div className="ddp__heading">
          <h3 className="ddp__title">Transactions — {drillDown.label}</h3>
          <span className="ddp__window">
            {drillDown.startDate} – {drillDown.endDate}
          </span>
          {data && (
            <span className="ddp__summary">
              {totalCount} transaction{totalCount === 1 ? '' : 's'} · {formatMoney(totalAmount)}
            </span>
          )}
        </div>
        <IconButton
          size="sm"
          label="Close transaction list"
          icon={<X />}
          onClick={() => setDrillDown(null)}
        />
      </div>

      {isLoading && <div className="report-loading">Loading…</div>}
      {isError && <div className="ddp__error">Could not load transactions.</div>}
      {data && rows.length === 0 && (
        <div className="reports-empty">No transactions match this selection.</div>
      )}

      {rows.length > 0 && (
        <Table
          label="Matching transactions"
          head={
            <>
              <TableHeaderCell>Date</TableHeaderCell>
              <TableHeaderCell>Account</TableHeaderCell>
              <TableHeaderCell>Payee</TableHeaderCell>
              <TableHeaderCell>Category</TableHeaderCell>
              <TableHeaderCell>Memo</TableHeaderCell>
              <TableHeaderCell align="end">Amount</TableHeaderCell>
            </>
          }
        >
          {rows.map((t) => {
            // The register's rule. This cell had its own, which read
            // `transfer_id` — the test the register dropped because an
            // unpaired leg has none — and never read `needs_category`.
            const category = categoryCellLabel(t, categoryLabels, onBudget.has(t.account_id))
            return (
              <TableRow key={t.id}>
                <TableCell quiet nowrap>
                  {t.date}
                </TableCell>
                <TableCell>{accountName.get(t.account_id) ?? ''}</TableCell>
                <TableCell>
                  {t.payee_of_record_id || t.counterpart_account_id
                    ? transactionDisplayPayee(t, payeeName, accountName)
                    : ''}
                </TableCell>
                <TableCell>
                  <Tooltip content={categoryCellHover(category)} block>
                    {categoryCellText(category)}
                  </Tooltip>
                </TableCell>
                <TableCell quiet clip>
                  {t.memo ?? ''}
                </TableCell>
                <TableCell
                  align="end"
                  negative={t.amount < 0}
                  // Also what the glow themes light (base.css).
                  className={t.amount < 0 ? 'ddp__amount--neg' : 'ddp__amount--pos'}
                >
                  {formatMoney(t.amount)}
                </TableCell>
              </TableRow>
            )
          })}
        </Table>
      )}

      {canLoadMore && (
        <Button
          size="sm"
          className="ddp__more"
          onClick={() => setLimit((l) => Math.min(l + PAGE_SIZE, MAX_ROWS))}
        >
          Load more ({rows.length} of {totalCount})
        </Button>
      )}
      {!canLoadMore && rows.length < totalCount && (
        <div className="ddp__truncated">
          Showing first {rows.length} of {totalCount} — narrow the date range to see the rest.
        </div>
      )}
    </div>
  )
}
