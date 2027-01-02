import { useRef } from 'react'
import { Link } from 'react-router-dom'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useEmergencyCoverageReport } from '../../../api/reports'
import { EmergencyFundCounting } from '../../emergencyFund/EmergencyFundCounting'
import { otherFigureNote, spreadsBills } from '../../../utils/essentialsFigures'
import { SpreadSinkingFundsToggle } from '../../common/SpreadSinkingFundsToggle/SpreadSinkingFundsToggle'
import { useFormatters } from '../../../hooks/useFormatters'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportInfoButton } from '../ReportInfoButton'
import { ReportErrorState } from '../ReportErrorState'
import { ReportRangeSelect } from './rangeSelect'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ChartTooltip } from './ChartTooltip'
import { COLOR_NET, COLOR_POSITIVE, COLOR_NEUTRAL } from './chartColors'
import {
  carriedFlatFrom,
  coverageTrend,
  coverageTrendPhrase,
  monthsCovered,
  monthsTick,
  monthsToTarget,
  standing,
} from './coverageView'
import { useReportMonths } from '../../../stores/reportStore'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { GuideTabLink } from '../../guide/GuideTabLink'
import { monthRange, throughMonth } from '../../../utils/reportMonths'
import { runwayStatement } from '../../../utils/runway'
import './EmergencyCoverageReport.css'
import { monthsPeriod } from '../../../utils/dateWindow'
import { ReportHeader } from '../ReportHeader'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'
import { Table, TableCell, TableHeaderCell, TableRow } from '../../ui'

interface Props {
  budgetId: string
}

/**
 * Whether the emergency fund covers a lean month, and for how long.
 *
 * The Essentials report answers what a lean month costs and carries how long
 * the fund lasts on it as one card's subtitle. This is the other question —
 * *am I covered, and is that getting better* — which is a stock measured
 * against a flow, and neither half belongs on a chart of monthly spending.
 * Putting a fund balance beside spending bars invites reading them as
 * comparable when they are not.
 *
 * Every figure here is served (`services/emergency_coverage.py`), including
 * "Covered", which is the runway rule at (Essentials, the fund) — the
 * Essentials report's own `fund_runway`, quoted rather than recomputed: two
 * pages that each divide the same pair of numbers are two pages that can
 * disagree. It takes out what the credit cards owe, and says so; the charts
 * are the fund alone over time.
 */
export function EmergencyCoverageReport({ budgetId }: Props) {
  const { formatMoney, formatMonthShort, formatDate } = useFormatters()
  // The second chart plots money. Its axis printed raw numbers — no currency
  // and no privacy mask — beside a tooltip and cards that both read $••••.
  const moneyAxis = useMoneyAxis()
  const months = useReportMonths()
  const { data, isLoading, isError, error, refetch } = useEmergencyCoverageReport(budgetId, months)
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />
  if (!data) return <div className="reports-empty">No data available.</div>

  const [low, high] = data.target_range
  const where = standing(data.covered.months, data.target_range)
  const covered = runwayStatement(data.covered, formatDate)
  const trend = coverageTrend(data.series)
  const toTarget = monthsToTarget(data.series)
  const chart = data.series.map((p) => ({
    month: formatMonthShort(p.month),
    Covered: p.coverage_months,
    Fund: p.fund_balance,
    [`${low}-month target`]: p.target_low,
    [`${high}-month target`]: p.target_high,
  }))
  const carriedFrom = carriedFlatFrom(data.series)
  const other = otherFigureNote(data.essentials, formatMoney)
  const fundTotal = data.fund.total
  // The chart is complete months, so it ends last month: said on its titles,
  // beside cards that read today's fund.
  const through = throughMonth(data.series.at(-1)?.month, formatMonthShort)
  const averaged = monthRange(
    data.essentials.window_start,
    data.essentials.window_end,
    formatMonthShort
  )

  return (
    <div>
      <div className="coverage-report__section surface">
        <ReportHeader>
          <ReportTitle report="emergency-fund" />
          <ReportInfoButton title="Emergency Fund">
            <p>
              How many months of <strong>essential</strong> spending your emergency fund would
              cover. <strong>Covered</strong> is the fund, less what your credit cards owe, divided
              by the essentials figure — the average of the last three complete months, the one the
              Guide’s target uses — so this page and the roadmap cannot tell different stories about
              the same household. It is the same rule as the Overview’s <strong>Runway</strong>,
              counting the fund alone. The charts show the fund itself over time, each month against
              the essentials figure as of that month, so the newest point differs from Covered by
              what the cards owe today.
            </p>
            <p>
              With <strong>Spread yearly bills over 12 months</strong> on, bills in categories
              tagged Long-term expense count as a twelfth of the last twelve months’ in every
              month’s average and in the targets, rather than landing whole in the month they were
              paid. A budget younger than a year has not seen every yearly bill yet, so it reads low
              until it has.
            </p>
            <p>
              The target moves. {low} months of essentials is not a fixed sum: as spending grows the
              target grows with it, and a fund standing still can lose coverage without losing a
              cent. That is why the second chart draws the band per month rather than as one line.
            </p>
            <p>
              The roadmap suggests {low}–{high} months once expensive debt is gone: the{' '}
              <strong>{low}-month</strong> and <strong>{high}-month targets</strong>.
            </p>
            <p>
              <GuideTabLink tab="aside" anchor="emergency-fund">
                What the emergency fund counts
              </GuideTabLink>
            </p>
          </ReportInfoButton>
          <div className="flex-row ms-auto">
            <ReportRangeSelect />
            <ReportExportButton
              reportId="emergency-fund"
              getRows={() =>
                data.series.map((p) => ({
                  month: p.month,
                  fund_balance: p.fund_balance,
                  essentials: p.essentials,
                  coverage_months: p.coverage_months,
                  target_low: p.target_low,
                }))
              }
              captureRef={captureRef}
            />
          </div>
        </ReportHeader>

        {data.tagged && (
          <SpreadSinkingFundsToggle
            budgetId={budgetId}
            longTermEssentials={data.long_term_essentials}
          />
        )}

        {!data.tagged ? (
          <div className="coverage-report__empty">
            <p>
              Nothing is tagged <strong>Essential</strong> yet, so there is no lean month to measure
              a fund against. Tag a category in its inspector on the Budget page and this report
              fills in — the <Link to="/reports?tab=essentials">Essentials report</Link> explains
              what to tag.
            </p>
          </div>
        ) : fundTotal === null ? (
          <div className="coverage-report__empty">
            <p>
              No emergency fund chosen yet. Nothing is guessed: IGAB counts the envelopes you tag{' '}
              <strong>Emergency fund</strong>, the off-budget accounts you mark as counting toward
              it, and anything you say you keep elsewhere.
            </p>
            <EmergencyFundCounting budgetId={budgetId} />
          </div>
        ) : (
          <div ref={captureRef} className="report-capture">
            <ReportPeriod {...monthsPeriod(data.series.map((p) => p.month))} />
            <MetricRow>
              <MetricCard
                label="Covered"
                value={covered.value}
                sub={
                  <>
                    {covered.detail}
                    {trend && (
                      <span className="coverage-report__sub-line">
                        {coverageTrendPhrase(trend)}
                      </span>
                    )}
                  </>
                }
                accent={where === 'within' || where === 'above'}
                warning={where === 'below'}
              />
              <MetricCard label="Fund" value={formatMoney(fundTotal)} />
              <MetricCard
                label={`${low}-month target`}
                value={formatMoney(data.target_low)}
                sub={
                  fundTotal >= data.target_low
                    ? 'Reached'
                    : `${formatMoney(data.target_low - fundTotal)} to go`
                }
                accent={fundTotal >= data.target_low}
              />
              <MetricCard
                label={`${high}-month target`}
                value={formatMoney(data.target_high)}
                sub={
                  fundTotal >= data.target_high
                    ? 'Reached'
                    : `${formatMoney(data.target_high - fundTotal)} to go`
                }
                accent={fundTotal >= data.target_high}
              />
              {toTarget !== null && (
                <MetricCard
                  label={`At this pace`}
                  value={`${toTarget} month${toTarget === 1 ? '' : 's'}`}
                  sub={`to ${low} months covered`}
                />
              )}
            </MetricRow>

            <EmergencyFundCounting budgetId={budgetId} />

            <p className="coverage-report__note">
              Covered is the fund
              {data.covered.card_debt > 0
                ? `, less ${formatMoney(data.covered.card_debt)} owed on your credit cards,`
                : ''}{' '}
              divided by what a lean month costs — {formatMoney(data.essentials.monthly)}/month, the
              average of {averaged ?? 'the last three complete months'}
              {spreadsBills(data.essentials, data.long_term_essentials)
                ? ', with yearly bills spread over 12 months'
                : ''}
              {other && ` (${other})`}. The{' '}
              <Link to="/reports?tab=essentials">Essentials report</Link> breaks that figure down by
              category.
              {carriedFrom !== null && (
                <>
                  {' '}
                  The self-reported part of your fund ({formatMoney(data.external_amount ?? 0)}) is
                  carried flat from {formatMonthShort(carriedFrom)}: IGAB cannot know what another
                  bank held before then.
                </>
              )}
            </p>

            <h3 className="coverage-report__chart-title">
              Months covered{through ? `, ${through}` : ''}
            </h3>
            <div className="coverage-report__chart">
              <ResponsiveContainer width="100%" height={240}>
                <ComposedChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                    tickFormatter={monthsTick}
                    label={{
                      value: 'months',
                      angle: -90,
                      position: 'insideLeft',
                      fontSize: 11,
                      fill: 'var(--text-muted)',
                    }}
                  />
                  {/* The band, not two lines: the roadmap suggests a range,
                      and drawing it as a range is what stops 3 reading as a
                      pass mark and 6 as a failure to hit it. */}
                  <ReferenceArea
                    y1={low}
                    y2={high}
                    fill={COLOR_POSITIVE}
                    fillOpacity={0.1}
                    stroke="none"
                  />
                  <Tooltip content={<ChartTooltip formatter={monthsCovered} />} />
                  <Line
                    type="monotone"
                    dataKey="Covered"
                    stroke={COLOR_NET}
                    strokeWidth={2}
                    dot={false}
                    connectNulls={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            <h3 className="coverage-report__chart-title">
              Fund against a moving target{through ? `, ${through}` : ''}
            </h3>
            <div className="coverage-report__chart">
              <ResponsiveContainer width="100%" height={240}>
                <ComposedChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <YAxis {...moneyAxis} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                  <Tooltip content={<ChartTooltip formatter={formatMoney} />} />
                  <Area
                    type="monotone"
                    dataKey="Fund"
                    stroke={COLOR_NET}
                    fill={COLOR_NET}
                    fillOpacity={0.15}
                    strokeWidth={2}
                  />
                  <Line
                    type="monotone"
                    dataKey={`${low}-month target`}
                    stroke={COLOR_POSITIVE}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey={`${high}-month target`}
                    stroke={COLOR_NEUTRAL}
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    dot={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            <Table
              label="Emergency fund coverage by month"
              head={
                <>
                  <TableHeaderCell>Month</TableHeaderCell>
                  <TableHeaderCell align="end">Fund</TableHeaderCell>
                  <TableHeaderCell align="end">Essentials / mo</TableHeaderCell>
                  <TableHeaderCell align="end">Covered</TableHeaderCell>
                  <TableHeaderCell align="end">{low}-month target</TableHeaderCell>
                </>
              }
            >
              {data.series.map((p) => (
                <TableRow key={p.month}>
                  <TableCell nowrap>{formatMonthShort(p.month)}</TableCell>
                  <TableCell align="end">{formatMoney(p.fund_balance)}</TableCell>
                  <TableCell align="end">{formatMoney(p.essentials)}</TableCell>
                  <TableCell align="end">
                    {p.coverage_months === null ? '—' : `${p.coverage_months}`}
                  </TableCell>
                  <TableCell align="end">{formatMoney(p.target_low)}</TableCell>
                </TableRow>
              ))}
            </Table>
          </div>
        )}
      </div>
    </div>
  )
}
