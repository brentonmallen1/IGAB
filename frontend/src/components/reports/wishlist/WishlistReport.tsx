import { useCallback, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useWishlistReport } from '../../../api/reports'
import { useBudgetMembers } from '../../../api/budgetMembers'
import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import type { WishlistRange } from '../../../types'
import {
  Button,
  Meter,
  SegmentedControl,
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
} from '../../ui'
import { ownerLabel } from '../../wishlist/wishOwner'
import { CHART_COLORS } from '../charts/chartColors'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportErrorState } from '../ReportErrorState'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { yearToDate } from '../../../utils/dateWindow'
import { ReportHeader } from '../ReportHeader'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'
import { ReportInfoButton } from '../ReportInfoButton'
import {
  chartPoints,
  coolOffWords,
  emptyLine,
  exportRows,
  isEmptyReport,
  letGoWhen,
  monthItemLines,
  outcomeRows,
  reportMetrics,
  whoseShares,
  type ChartPoint,
} from './wishlistReportView'

interface Props {
  budgetId: string
}

const RANGES = [
  { value: 'year' as const, label: 'This year' },
  { value: 'all' as const, label: 'All time' },
]

/** The one series: the first slot of the chart palette, as a single-series
 *  chart takes it (`chartColors.ts`). Not a status colour — money not spent
 *  is a running total, not good or bad news. */
const LINE = CHART_COLORS[0]

/**
 * What the wait did: what was not spent, how often a purchase waited out its
 * cool-off, what is still waiting, and how each item ended — over the
 * calendar year so far or all time. Every figure is served
 * (`guide.wishlist.wishlist_figures` and `report_series`, at the price now);
 * `wishlistReportView` only words them.
 */
export function WishlistReport({ budgetId }: Props) {
  const { formatMoney, formatMonth, formatMonthShort, formatDayMonth, formatDate } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const chartHeight = useChartHeight(240)
  const [range, setRange] = useState<WishlistRange>('year')
  const { data, isLoading, isError, error, refetch } = useWishlistReport(budgetId, range)
  const { data: members = [] } = useBudgetMembers(budgetId)
  const ownerName = useCallback((id: string | null) => ownerLabel(id, members), [members])
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />
  if (!data) return null

  const points = chartPoints(data.cumulative, formatMoney)
  const last = points.at(-1)
  const letGoDay = range === 'year' ? formatDayMonth : formatDate

  return (
    <div className="report-section surface">
      <ReportHeader>
        <ReportTitle report="wishlist" />
        <ReportInfoButton title="Wishlist">
          <p>
            What waiting did. <strong>Not spent</strong> is what the things you let go would have
            cost at their price when you let them go: the latest price seen, or the one you entered.{' '}
            <strong>Bought only after the cool-off</strong> counts the things you bought once their
            cool-off was over.
          </p>
          <p>
            An ending counts in the window it falls in: this year (January 1 to today) or all time.{' '}
            <strong>Still waiting</strong> is the list as it stands today, whatever the window. The
            household’s usual is {coolOffWords(data.cooling_days)}.
          </p>
          <p>Nothing here is money in the budget. The wishlist only names an envelope.</p>
        </ReportInfoButton>
        <SegmentedControl
          label="Window"
          size="sm"
          value={range}
          onValueChange={setRange}
          options={RANGES}
        />
        <div className="flex-row ms-auto">
          <Button variant="link" size="sm" asChild>
            <Link to="/wishlist">Back to the wishlist</Link>
          </Button>
          <ReportExportButton
            reportId="wishlist"
            getRows={() => exportRows(data, ownerName)}
            captureRef={captureRef}
          />
        </div>
      </ReportHeader>

      {isEmptyReport(data) ? (
        <div className="reports-empty">
          <p>{emptyLine(range)}</p>
        </div>
      ) : (
        <div ref={captureRef} className="report-capture">
          <ReportPeriod {...(range === 'year' ? yearToDate() : {})} />
          <MetricRow>
            {reportMetrics(data, formatMoney).map((m) => (
              <MetricCard key={m.label} label={m.label} value={m.value} sub={m.sub} />
            ))}
          </MetricRow>

          <section aria-labelledby="wishlist-report-chart" className="flex flex-col gap-sm">
            <div className="flex flex-col gap-2xs">
              <h3 id="wishlist-report-chart" className="m-0 text-base font-semibold text-fg">
                Not spent, adding up
              </h3>
              <p className="m-0 text-sm text-fg-secondary">
                The price of each thing you let go, added in the month you let it go.
              </p>
            </div>
            {points.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">Nothing let go yet.</p>
            ) : (
              <ResponsiveContainer width="100%" height={chartHeight}>
                <AreaChart data={points} margin={{ top: 16, right: 56, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} stroke="var(--edge)" />
                  <XAxis
                    dataKey="month"
                    tickFormatter={formatMonthShort}
                    tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={16}
                  />
                  <YAxis
                    tickFormatter={moneyAxis.tickFormatter}
                    tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                    width={moneyAxis.width}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    content={({ active, payload }) => (
                      <MonthTip
                        active={active}
                        point={payload?.[0]?.payload as ChartPoint | undefined}
                        money={formatMoney}
                        monthName={formatMonth}
                      />
                    )}
                    cursor={{ stroke: 'var(--edge-strong)' }}
                    isAnimationActive={false}
                  />
                  <Area
                    type="stepAfter"
                    dataKey="total"
                    name="Not spent"
                    stroke={LINE}
                    strokeWidth={2}
                    fill={LINE}
                    fillOpacity={0.12}
                    dot={false}
                    activeDot={{ r: 4, stroke: 'var(--surface-raised)', strokeWidth: 2 }}
                    isAnimationActive={false}
                    label={(props: { index?: number; x?: number | string; y?: number | string }) =>
                      // The running total at its end, so the figure is read
                      // without a hover.
                      props.index === points.length - 1 && last ? (
                        <text
                          x={Number(props.x) + 8}
                          y={Number(props.y)}
                          dy={4}
                          fill="var(--text-primary)"
                          fontSize={12}
                          fontWeight={600}
                        >
                          {formatMoney(last.total)}
                        </text>
                      ) : (
                        <g />
                      )
                    }
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </section>

          <div className="grid gap-lg desktop:grid-cols-3">
            <section
              aria-labelledby="wishlist-report-let-go"
              className="flex min-w-0 flex-col gap-sm desktop:col-span-2"
            >
              <h3 id="wishlist-report-let-go" className="m-0 text-base font-semibold text-fg">
                What you let go, and why
              </h3>
              {data.let_go.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">
                  Nothing let go {range === 'year' ? 'this year' : 'yet'}.
                </p>
              ) : (
                <Table
                  label="What you let go"
                  head={
                    <>
                      <TableHeaderCell>Item</TableHeaderCell>
                      <TableHeaderCell align="end">Not spent</TableHeaderCell>
                      <TableHeaderCell>Why</TableHeaderCell>
                    </>
                  }
                >
                  {data.let_go.map((row) => (
                    <TableRow key={row.item_id}>
                      <TableCell>
                        <span className="block font-semibold text-fg">{row.name}</span>
                        <span className="block text-xs text-fg-muted">
                          {[
                            ownerName(row.owner_user_id),
                            row.let_go_on ? letGoDay(row.let_go_on) : null,
                            letGoWhen(row.waited_out),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      </TableCell>
                      <TableCell align="end" className="whitespace-nowrap tabular-nums">
                        {formatMoney(row.price)}
                      </TableCell>
                      {/* No reason reads as such, never as an empty quote. */}
                      <TableCell quiet={!row.reason} className={row.reason ? '' : 'italic'}>
                        {row.reason ?? 'No reason given'}
                      </TableCell>
                    </TableRow>
                  ))}
                </Table>
              )}
            </section>

            <div className="flex min-w-0 flex-col gap-lg">
              <section aria-labelledby="wishlist-report-whose" className="flex flex-col gap-sm">
                <h3 id="wishlist-report-whose" className="m-0 text-base font-semibold text-fg">
                  Not spent, by whose
                </h3>
                {data.by_whose.length === 0 ? (
                  <p className="m-0 text-sm text-fg-muted">Nothing let go yet.</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-sm p-0">
                    {whoseShares(data.by_whose, ownerName).map((w) => (
                      <li key={w.key} className="flex flex-col gap-xs">
                        <span className="flex justify-between gap-sm text-sm text-fg">
                          <span className="truncate">{w.name}</span>
                          <span className="tabular-nums">{formatMoney(w.total)}</span>
                        </span>
                        <Meter
                          value={w.share}
                          label={`Not spent, ${w.name}`}
                          valueText={formatMoney(w.total)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="wishlist-report-ended" className="flex flex-col gap-sm">
                <h3 id="wishlist-report-ended" className="m-0 text-base font-semibold text-fg">
                  How each one ended
                </h3>
                <Table
                  label="How each one ended"
                  head={
                    <>
                      <TableHeaderCell>Ending</TableHeaderCell>
                      <TableHeaderCell align="end">Items</TableHeaderCell>
                    </>
                  }
                >
                  {outcomeRows(data.outcomes).map((o) => (
                    <TableRow key={o.key}>
                      <TableCell quiet>{o.label}</TableCell>
                      <TableCell align="end" className="tabular-nums">
                        {o.count}
                      </TableCell>
                    </TableRow>
                  ))}
                </Table>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** The chart's tooltip: the month, the running total, and what was let go
 *  that month. Drawn in the overlay surface and the text tokens. */
function MonthTip({
  active,
  point,
  money,
  monthName,
}: {
  active?: boolean
  point?: ChartPoint
  money: (n: number) => string
  monthName: (iso: string) => string
}) {
  if (!active || !point) return null
  return (
    <div
      role="status"
      className="flex w-max flex-col gap-2xs rounded-md border border-edge bg-overlay px-sm py-xs text-xs whitespace-nowrap shadow-overlay"
    >
      <span className="font-semibold text-fg">{monthName(point.month)}</span>
      <span className="text-fg tabular-nums">{money(point.total)} not spent so far</span>
      {/* One line per item: the box is as wide as its longest line, never
          squeezed to a word by the chart's tooltip wrapper. */}
      {monthItemLines(point).map((line, i) => (
        <span key={i} className="text-fg-secondary">
          {line}
        </span>
      ))}
    </div>
  )
}
