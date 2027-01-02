import { useMemo, useRef } from 'react'
import { useCategoryHistoryReport } from '../../../api/reports'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { useFormatters } from '../../../hooks/useFormatters'
import { useChartHeight } from '../../../hooks/useChartHeight'
import { groupedCategorySections } from '../../../utils/categoryPickers'
import { GroupedCategoryOptions } from '../../common/GroupedCategoryOptions/GroupedCategoryOptions'
import { ReportErrorState } from '../ReportErrorState'
import { ReportRangeSelect } from './rangeSelect'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportInfoButton, ReportScopeNote } from '../ReportInfoButton'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { averagedOver, completeMonths } from './averagedOver'
import { AssignedSpentChart } from '../shared/AssignedSpentChart'
import { shortBy } from '../shared/assignedSpentView'
import { planSpentDrill, useReportMonths, useReportStore } from '../../../stores/reportStore'
import { completeMonthRows, monthRange, reportMonthLabel } from '../../../utils/reportMonths'
import { sumAmounts } from '../../../utils/money'
import { monthsPeriod, monthWindow } from '../../../utils/dateWindow'
import { ReportHeader } from '../ReportHeader'
import { DrillFigure } from '../shared/DrillFigure'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'
import { Select, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'

interface Props {
  budgetId: string
}

/** One category, month by month: assigned, spent, and what was left — the
 *  budget page's own assigned, activity and available, and the plan
 *  reports' Spent. */
export function CategoryHistoryReport({ budgetId }: Props) {
  const { formatMoney, formatMoneyOrDash, formatMonthShort } = useFormatters()
  const chartHeight = useChartHeight(320)
  const storedId = useReportStore((s) => s.historyCategoryId)
  const setCategoryId = useReportStore((s) => s.setHistoryCategoryId)
  const months = useReportMonths()
  const captureRef = useRef<HTMLDivElement>(null)
  const { data: categories = [] } = useCategories(budgetId)
  const { data: groups = [] } = useCategoryGroups(budgetId)
  const pickable = useMemo(() => categories.filter((c) => c.is_categorizable), [categories])
  const sections = useMemo(() => groupedCategorySections(pickable, groups), [pickable, groups])
  // A remembered pick that no longer names a category you can pick (deleted,
  // archived, another budget's) asks again rather than asking the server.
  const categoryId = pickable.some((c) => c.id === storedId) ? storedId : ''
  const { data, isLoading, isError, error, refetch } = useCategoryHistoryReport(
    budgetId,
    categoryId || null,
    months
  )

  const rows = data?.months ?? []
  const chartRows = rows.map((m) => ({
    key: m.month,
    label: reportMonthLabel(m.month, m.partial_month, formatMonthShort),
    partial: m.partial_month,
    assigned: m.assigned,
    spent: m.spent,
    over: shortBy(m.available),
    available: m.available,
  }))
  // An em dash for an income category, which holds no money — its
  // `available` is a lifetime carryover the budget page never draws.
  const latestAvailable = rows[rows.length - 1]?.available ?? null
  const availableNow = formatMoneyOrDash(latestAvailable)

  // The cards read complete months only: the running month's plan is all in
  // from the 1st while its spending arrives over the month, and adding it in
  // read every category low at the start of a month. The average is served,
  // over the same complete months.
  const complete = completeMonthRows(rows)
  const spent = sumAmounts(complete.map((m) => m.spent))
  const assigned = sumAmounts(complete.map((m) => m.assigned))
  const covered = monthRange(complete[0]?.month, complete.at(-1)?.month, formatMonthShort)
  const over = covered ?? `over ${completeMonths(complete.length)}`
  const anyMovedIn = rows.some((m) => m.moved_in !== 0)
  const anyMovedOut = rows.some((m) => m.moved_out !== 0)

  return (
    <div className="report-section surface">
      <ReportHeader>
        <ReportTitle report="category-history" />
        <ReportInfoButton title="Category History">
          <p>
            One category over time: what was assigned each month, what was spent, and what was left
            at month end. Assigned, Activity and Available are the budget page&apos;s own figures.
          </p>
          <p>
            <strong>Spent</strong> is net of refunds and leaves out money moved into or out of the
            envelope — a transfer from savings, or to a brokerage, is not spending, though Activity
            nets it. It is the figure the plan reports count. The red part of a Spent bar is what
            the envelope did not have. The mark across a bar is what was assigned, and the line is
            Available.
          </p>
          <p>
            The totals and the average cover the picker&apos;s complete months. The month in
            progress is drawn after them, marked <em>so far</em>.
          </p>
          <ReportScopeNote report="category-history" />
        </ReportInfoButton>
        <div className="flex-row">
          <Select
            size="sm"
            className="report-select"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            aria-label="Category"
          >
            <option value="">Pick a category…</option>
            <GroupedCategoryOptions groups={sections} />
          </Select>
          <ReportRangeSelect />
        </div>
        <div style={{ marginLeft: 'auto' }}>
          <ReportExportButton
            reportId="category-history"
            getRows={() =>
              rows.map((m) => ({
                month: m.month,
                partial_month: m.partial_month,
                assigned: m.assigned,
                moved_in: m.moved_in,
                moved_out: m.moved_out,
                spent: m.spent,
                activity: m.activity,
                available: m.available,
              }))
            }
            captureRef={captureRef}
          />
        </div>
      </ReportHeader>

      {!categoryId ? (
        <div className="reports-empty">
          <p>Pick a category to see its month-by-month history.</p>
        </div>
      ) : isLoading ? (
        <div className="report-loading">Loading...</div>
      ) : isError ? (
        <ReportErrorState error={error} onRetry={() => refetch()} />
      ) : data ? (
        <div ref={captureRef} className="report-capture">
          <ReportPeriod {...monthsPeriod(rows.map((m) => m.month))} />
          <MetricRow>
            <MetricCard label="Assigned" value={formatMoney(assigned)} sub={over} />
            <MetricCard label="Spent (net of refunds)" value={formatMoney(spent)} sub={over} />
            <MetricCard
              label="Average spent"
              value={data.months_averaged > 0 ? formatMoney(data.average_spent) : '—'}
              sub={averagedOver('per month', data.months_averaged)}
            />
            <MetricCard label="Available now" value={availableNow} />
          </MetricRow>
          <AssignedSpentChart
            rows={chartRows}
            height={chartHeight}
            tickFormatter={formatMonthShort}
          />
          <Table
            label={`${data.category_name} by month`}
            head={
              <>
                <TableHeaderCell>Month</TableHeaderCell>
                <TableHeaderCell align="end">Assigned</TableHeaderCell>
                {anyMovedIn && <TableHeaderCell align="end">Moved in</TableHeaderCell>}
                {anyMovedOut && <TableHeaderCell align="end">Moved out</TableHeaderCell>}
                <TableHeaderCell align="end">Spent</TableHeaderCell>
                <TableHeaderCell align="end">Activity</TableHeaderCell>
                <TableHeaderCell align="end">Available</TableHeaderCell>
              </>
            }
          >
            {rows.map((m) => {
              const label = reportMonthLabel(m.month, m.partial_month, formatMonthShort)
              // The running month's window ends today, as its figures do.
              const { start, end } = monthWindow(m.month)
              return (
                <TableRow key={m.month}>
                  <TableCell nowrap>{label}</TableCell>
                  <TableCell align="end">{formatMoney(m.assigned)}</TableCell>
                  {anyMovedIn && <TableCell align="end">{formatMoney(m.moved_in)}</TableCell>}
                  {anyMovedOut && <TableCell align="end">{formatMoney(m.moved_out)}</TableCell>}
                  <TableCell align="end">
                    <DrillFigure
                      amount={m.spent}
                      of={`Spent, ${label}`}
                      drill={planSpentDrill(
                        { categoryIds: [data.category_id] },
                        `${data.category_name} · ${label}`,
                        { startDate: start, endDate: end }
                      )}
                    />
                  </TableCell>
                  <TableCell align="end">{formatMoney(m.activity)}</TableCell>
                  <TableCell align="end" negative={(m.available ?? 0) < 0}>
                    {formatMoneyOrDash(m.available)}
                  </TableCell>
                </TableRow>
              )
            })}
          </Table>
        </div>
      ) : null}
    </div>
  )
}
