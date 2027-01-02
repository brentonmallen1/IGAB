import { useRef, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  Cell,
} from 'recharts'
import { useReportStore } from '../../../stores/reportStore'
import { usePayeeAnalysisReport } from '../../../api/reports'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { ReportErrorState } from '../ReportErrorState'
import { DrillDownTable } from '../DrillDownTable'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { CHART_COLORS, TOOLTIP_STYLE } from './chartColors'
import { ReportInfoButton, ReportScopeNote, SpendingClassNote } from '../ReportInfoButton'
import { LogScaleToggle, logAxisProps } from './logScale'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { truncateLabel } from '../../../utils/truncateLabel'
import { PAYEE_RANKED } from './reportControls'
import { payeeSubName, recurringRule } from './payeeView'
import { ReportHeader } from '../ReportHeader'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'
import { SegmentedControl } from '../../ui'

interface Props {
  budgetId: string
}

/** How many the Top view draws and lists. Every "shown" label reads this or
 *  the rows themselves: the help said 25 while the chart drew 20, and the
 *  Total Payees card said "top 25 shown" above a table footer saying "20". */
const TOP_SHOWN = 20

export function PayeeReport({ budgetId }: Props) {
  const { formatMoney } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const { filters, setDrillDown } = useReportStore()
  const payeeIds = filters.payeeIds.length > 0 ? filters.payeeIds : undefined
  const acctIds = filters.accountIds.length > 0 ? filters.accountIds : undefined
  const { data, isLoading, isError, error, refetch } = usePayeeAnalysisReport(
    budgetId,
    filters.startDate,
    filters.endDate,
    // The ranked top N; recurring mode reads all of them.
    PAYEE_RANKED,
    payeeIds,
    acctIds
  )
  const [view, setView] = useState<'top' | 'recurring'>('top')
  const [logScale, setLogScale] = useState(false)
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />

  const payees = data?.payees ?? []
  const recurring = payees.filter((p) => p.is_recurring)
  const displayed = view === 'recurring' ? recurring : payees.slice(0, TOP_SHOWN)

  const chartData = displayed.map((p) => ({
    name: truncateLabel(p.payee_name, 18),
    fullName: p.payee_name,
    payeeId: p.payee_id,
    Amount: p.total,
    Purchases: p.count,
    isRecurring: p.is_recurring,
  }))

  /** Every leaf row of the classes the ranking counted, at this payee of
   *  record, whichever way it went. It listed parent rows of every class
   *  with outflows only, so a returned order was missing from a list whose
   *  bar it had lowered — and a split's savings leg was in a list whose bar
   *  had left it out. */
  function drillTo(payeeId: string, name: string) {
    if (!data) return
    setDrillDown({
      kind: 'payee',
      label: name,
      scope: 'leaf',
      payeeIds: [payeeId],
      activityClasses: data.counted_classes,
      startDate: filters.startDate,
      endDate: filters.endDate,
    })
  }

  const tableRows = displayed.map((p) => ({
    id: p.payee_id,
    name: p.payee_name,
    subName: payeeSubName(p),
    amount: p.total,
    pct: p.pct,
  }))

  // The server's own figure, over EVERY payee in the window — not a sum of
  // the 25 it ranked. `pct` is a share of this, so a client-side sum of the
  // visible rows disagreed with the percentages beside them.
  const grandTotal = Number(data?.total ?? 0)
  // Served, never the rows' length — that is the ranking cap. No response
  // means no payees, and nothing below draws.
  const payeeCount = data?.payee_count ?? 0
  const ranked = payees.length
  const rule = recurringRule(data?.recurring_min_months ?? null)

  return (
    <div className="report-section surface">
      <ReportHeader>
        <ReportTitle report="payees" />
        <ReportInfoButton title="Payees">
          <p>
            Ranks your top payees by total spending in the selected period, net of refunds: a return
            lowers its shop&apos;s total. A payee is <strong>recurring</strong> when it was paid in
            at least half the months of the range, and in no fewer than three; a range shorter than
            three months calls nothing recurring. The count is purchases — a trip split across
            envelopes is one.
          </p>
          <p>
            The chart and table show the <strong>{TOP_SHOWN} largest</strong> payees (Recurring
            mode: the recurring ones among the {PAYEE_RANKED} largest); the Total Payees card and
            Total Spent cover <strong>every</strong> payee in the period, so the rows below can add
            up to less than the total. Each row&apos;s percentage is a share of that whole.
          </p>
          <p>
            Use <em>Recurring</em> mode to focus only on fixed or habitual expenses — subscriptions,
            utilities, regular vendors. These are the easiest targets for cutting predictable
            spending.
          </p>
          <ReportScopeNote report="payees" />
          <SpendingClassNote />
        </ReportInfoButton>
        <p className="report-section__subtitle">Top payees by spending. {rule}.</p>
        <div className="flex-row ms-auto">
          <SegmentedControl
            label="Payees"
            size="sm"
            value={view}
            onValueChange={setView}
            options={[
              { value: 'top', label: 'Top 20' },
              {
                value: 'recurring',
                label: `Recurring (${recurring.length})`,
                disabled: data?.recurring_min_months === null,
                title: data?.recurring_min_months === null ? rule : undefined,
              },
            ]}
          />
          <LogScaleToggle enabled={logScale} onToggle={() => setLogScale((v) => !v)} />
          <ReportExportButton
            reportId="payees"
            getRows={() =>
              payees.map((p) => ({
                payee: p.payee_name,
                total: p.total,
                count: p.count,
                pct: p.pct,
                recurring: p.is_recurring,
              }))
            }
            captureRef={captureRef}
            window={{ start: filters.startDate, end: filters.endDate }}
          />
        </div>
      </ReportHeader>

      <div ref={captureRef} className="report-capture">
        <ReportPeriod start={filters.startDate} end={filters.endDate} />
        {payees.length > 0 && (
          <MetricRow>
            {/* The window's payee count, served. This card read
                `payees.length` — the server's ranking cap — so a budget with
                three hundred payees was told it had 25, beside a Total Spent
                that was those 25 rows added up. */}
            <MetricCard
              label="Total Payees"
              value={String(payeeCount)}
              sub={displayed.length < payeeCount ? `${displayed.length} shown` : undefined}
            />
            <MetricCard
              label="Recurring Payees"
              value={String(recurring.length)}
              sub={ranked < payeeCount ? `of the top ${ranked}` : undefined}
            />
            <MetricCard
              label="Total Spent"
              value={formatMoney(grandTotal)}
              // The served total honours the toolbar's payee filter.
              sub={payeeIds ? 'selected payees' : 'all payees'}
            />
          </MetricRow>
        )}

        {chartData.length === 0 ? (
          <div className="reports-empty">No spending data for this period.</div>
        ) : (
          <>
            <ResponsiveContainer width="100%" height={Math.max(300, chartData.length * 34)}>
              <BarChart
                data={chartData}
                layout="vertical"
                margin={{ top: 4, right: 80, left: 4, bottom: 4 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="var(--border-color)"
                  horizontal={false}
                />
                <XAxis
                  type="number"
                  tickFormatter={moneyAxis.tickFormatter}
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  {...logAxisProps(logScale)}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  width={140}
                />
                <Tooltip
                  formatter={(v: unknown, name: unknown) =>
                    name === 'Amount' ? [formatMoney(Number(v)), name] : [Number(v), String(name)]
                  }
                  offset={16}
                  isAnimationActive={false}
                  {...TOOLTIP_STYLE}
                />
                <Bar
                  dataKey="Amount"
                  barSize={14}
                  radius={[0, 2, 2, 0]}
                  cursor="pointer"
                  onClick={(data) => {
                    const d = data as {
                      payeeId?: string
                      fullName?: string
                      payload?: { payeeId?: string; fullName?: string }
                    }
                    const id = d.payeeId ?? d.payload?.payeeId
                    const name = d.fullName ?? d.payload?.fullName
                    if (id && name) drillTo(id, name)
                  }}
                >
                  {chartData.map((entry, i) => (
                    <Cell
                      key={i}
                      fill={entry.isRecurring ? CHART_COLORS[1] : CHART_COLORS[0]}
                      fillOpacity={0.85}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
            <div className="chart-key">
              <span className="chart-key__item">
                <span className="chart-key__swatch" style={{ background: CHART_COLORS[0] }} />
                Occasional
              </span>
              <span className="chart-key__item">
                <span className="chart-key__swatch" style={{ background: CHART_COLORS[1] }} />
                {rule}
              </span>
            </div>
            <DrillDownTable
              rows={tableRows}
              wider={{ total: grandTotal, count: payeeCount, label: 'payees' }}
              pctIsShare
              amountLabel="Spent"
              onRowClick={(row) => drillTo(row.id, row.name)}
            />
          </>
        )}
      </div>
    </div>
  )
}
