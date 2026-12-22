import { useRef } from 'react'
import { Link } from 'react-router-dom'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useDispensableReport } from '../../../api/reports'
import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { sectionHref } from '../../../pages/SettingsPage/settingsSections'
import { useReportStore } from '../../../stores/reportStore'
import { today } from '../../../utils/dates'
import { formatMoneyWithOptions } from '../../../utils/money'
import { systemTagName } from '../../settings/TagsPanel/systemTagHelp'
import { Button, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { CHART_COLORS } from '../charts/chartColors'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportErrorState } from '../ReportErrorState'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ReportHeader } from '../ReportHeader'
import { ReportInfoButton, ReportScopeNote } from '../ReportInfoButton'
import { periodHeading } from '../overviewMetrics'
import {
  categoryRows,
  dispensableMetrics,
  exportRows,
  monthBars,
  toneClass,
  type MonthBar,
} from './dispensableView'

interface Props {
  budgetId: string
}

const TAGS_HREF = sectionHref({ id: 'tags', page: 'settings' })

/** The one series, as a single-series chart takes it (`chartColors.ts`).
 *  Months outside the range are the same colour, fainter. */
const BAR = CHART_COLORS[0]

/**
 * What went to envelopes tagged Dispensable over the shared range, beside the
 * equal-length window before it: the total, how many purchases, how many were
 * small, the year that adds up to, and twelve months of it. The server counts
 * (`services/dispensable.py`); `dispensableView` pairs each figure with its
 * change. Changes are coloured by direction and never worded as a verdict.
 */
export function DispensableReport({ budgetId }: Props) {
  const { formatMoney, formatMonth, formatMonthShort, formatDayMonth, settings } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const chartHeight = useChartHeight(220)
  const { filters, setDrillDown } = useReportStore()
  const { data, isLoading, isError, error, refetch } = useDispensableReport(
    budgetId,
    filters.startDate,
    filters.endDate
  )
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />
  if (!data) return null

  const tag = systemTagName('dispensable')
  const now = today()
  const period = periodHeading(
    data.start_date,
    data.end_date,
    now,
    formatMonthShort,
    formatDayMonth
  )
  const before =
    data.previous_start && data.previous_end
      ? periodHeading(data.previous_start, data.previous_end, now, formatMonthShort, formatDayMonth)
      : null
  const bars = monthBars(data)
  const rows = categoryRows(data, formatMoney)

  return (
    <div className="report-section surface">
      <ReportHeader>
        <h2 className="report-section__title">Dispensable</h2>
        <ReportInfoButton title="Dispensable">
          <p>
            What went to categories tagged <strong>{tag}</strong> — the things you could do without
            — net of refunds. Each figure sits beside the same number of days just before the range;
            green is less than then, red is more.
          </p>
          <p>
            A <strong>purchase</strong> is one transaction: a split’s tagged lines together are one
            purchase, of what they came to. <strong>Over a year</strong> is the range’s total at the
            same daily rate for 365 days.
          </p>
          <p>The tag changes nothing else: Income Split and every other report ignore it.</p>
          <ReportScopeNote report="dispensable" />
        </ReportInfoButton>
        <div className="ms-auto">
          <ReportExportButton
            reportId="dispensable"
            getRows={() => exportRows(data)}
            captureRef={captureRef}
            window={{ start: data.start_date, end: data.end_date }}
          />
        </div>
      </ReportHeader>

      {data.tagged_category_count === 0 ? (
        <div className="reports-empty flex flex-col gap-sm">
          <p className="m-0">
            Nothing is tagged <strong>{tag}</strong> yet. Tag the categories you could do without —
            coffee, takeout, small buys — and this report adds them up.
          </p>
          <p className="m-0">
            <Button variant="link" asChild>
              <Link to={TAGS_HREF}>Choose {tag} categories in Settings → Tags</Link>
            </Button>
          </p>
        </div>
      ) : (
        <div ref={captureRef} className="report-capture flex flex-col gap-lg">
          <p className="m-0 text-sm text-fg-secondary">
            {period}
            {before ? ` · against ${before}` : ' · the window before predates the budget'}
          </p>
          <MetricRow>
            {dispensableMetrics(data, formatMoney, (n) =>
              formatMoneyWithOptions(n, settings.currencyCode, settings.numberFormat)
            ).map((m) => (
              <MetricCard
                key={m.label}
                label={m.label}
                value={m.value}
                sub={m.sub}
                delta={m.delta ?? undefined}
              />
            ))}
          </MetricRow>

          <section aria-labelledby="dispensable-months" className="flex flex-col gap-sm">
            <h3 id="dispensable-months" className="m-0 text-base font-semibold text-fg">
              Month by month
            </h3>
            <p className="m-0 text-sm text-fg-secondary">
              Months in the range are solid. The last month is the month so far when the range ends
              before it does.
            </p>
            <ResponsiveContainer width="100%" height={chartHeight}>
              <BarChart data={bars} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--edge)" />
                <XAxis
                  dataKey="month"
                  tickFormatter={formatMonthShort}
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={8}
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
                      bar={payload?.[0]?.payload as MonthBar | undefined}
                      money={formatMoney}
                      monthName={formatMonth}
                    />
                  )}
                  cursor={{ fill: 'var(--edge)' }}
                  isAnimationActive={false}
                />
                <Bar dataKey="total" name="Spent" isAnimationActive={false}>
                  {bars.map((b) => (
                    <Cell key={b.month} fill={BAR} fillOpacity={b.inRange ? 1 : 0.35} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </section>

          <div className="grid gap-lg desktop:grid-cols-3">
            <section
              aria-labelledby="dispensable-categories"
              className="flex min-w-0 flex-col gap-sm desktop:col-span-2"
            >
              <h3 id="dispensable-categories" className="m-0 text-base font-semibold text-fg">
                By category
              </h3>
              {rows.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">Nothing spent in this range.</p>
              ) : (
                <Table
                  label="By category"
                  head={
                    <>
                      <TableHeaderCell>Category</TableHeaderCell>
                      <TableHeaderCell align="end">Purchases</TableHeaderCell>
                      <TableHeaderCell align="end">Spent</TableHeaderCell>
                      <TableHeaderCell align="end">Vs before</TableHeaderCell>
                    </>
                  }
                >
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell>
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() =>
                            setDrillDown({
                              kind: 'category',
                              label: `${row.name} · ${tag}`,
                              scope: 'leaf',
                              categoryIds: [row.id],
                              dispensable: true,
                              startDate: data.start_date,
                              endDate: data.end_date,
                            })
                          }
                        >
                          {row.name}
                        </Button>
                        <span className="block text-xs text-fg-muted">{row.group}</span>
                      </TableCell>
                      <TableCell align="end" className="tabular-nums">
                        {row.purchases}
                      </TableCell>
                      <TableCell align="end" className="whitespace-nowrap tabular-nums">
                        {formatMoney(row.total)}
                      </TableCell>
                      <TableCell
                        align="end"
                        className={`whitespace-nowrap tabular-nums ${toneClass(row.tone)}`}
                      >
                        {row.change ?? ''}
                      </TableCell>
                    </TableRow>
                  ))}
                </Table>
              )}
            </section>

            <section aria-labelledby="dispensable-repeats" className="flex min-w-0 flex-col gap-sm">
              <h3 id="dispensable-repeats" className="m-0 text-base font-semibold text-fg">
                Bought from again
              </h3>
              {data.repeat_payees.length === 0 ? (
                <p className="m-0 text-sm text-fg-muted">No payee more than once in this range.</p>
              ) : (
                <Table
                  label="Bought from again"
                  head={
                    <>
                      <TableHeaderCell>Payee</TableHeaderCell>
                      <TableHeaderCell align="end">Times</TableHeaderCell>
                      <TableHeaderCell align="end">Spent</TableHeaderCell>
                    </>
                  }
                >
                  {data.repeat_payees.map((p) => (
                    <TableRow key={p.payee_id}>
                      <TableCell>{p.name}</TableCell>
                      <TableCell align="end" className="tabular-nums">
                        {p.purchases}
                      </TableCell>
                      <TableCell align="end" className="whitespace-nowrap tabular-nums">
                        {formatMoney(p.total)}
                      </TableCell>
                    </TableRow>
                  ))}
                </Table>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  )
}

/** The chart's tooltip: the month and what it came to. */
function MonthTip({
  active,
  bar,
  money,
  monthName,
}: {
  active?: boolean
  bar?: MonthBar
  money: (n: number) => string
  monthName: (iso: string) => string
}) {
  if (!active || !bar) return null
  return (
    <div
      role="status"
      className="flex w-max flex-col gap-2xs rounded-md border border-edge bg-overlay px-sm py-xs text-xs whitespace-nowrap shadow-overlay"
    >
      <span className="font-semibold text-fg">
        {monthName(bar.month)}
        {bar.partial ? ' so far' : ''}
      </span>
      <span className="text-fg tabular-nums">{money(bar.total)}</span>
    </div>
  )
}
