import { useRef, useState } from 'react'
import {
  Area,
  ComposedChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { Calendar } from 'lucide-react'
import { useCashProjectionReport } from '../../../api/reports'
import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { ReportErrorState } from '../ReportErrorState'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportInfoButton, ReportScopeNote } from '../ReportInfoButton'
import { ChartTooltip } from './ChartTooltip'
import {
  MEDIAN_LABEL,
  PROJECTION_BANDS,
  STOPPED_LABEL,
  STOPPED_OFF_CHART_NOTE,
  chosenStoppedOption,
  moneyAvailable,
  projectionRows,
  projectionTooltipEntries,
  projectionWarning,
  spendingAvailable,
  stoppedLineOnChart,
  type ProjectionRow,
} from './cashProjectionView'
import { HORIZON_OPTIONS } from './reportControls'
import { useReportStore } from '../../../stores/reportStore'
import {
  RUNWAY_MONEY_OPTIONS,
  RUNWAY_SPENDING_OPTIONS,
  runwayBasis,
  runwayStatement,
} from '../../../utils/runway'
import { monthRange } from '../../../utils/reportMonths'
import './CashProjectionReport.css'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ReportHeader } from '../ReportHeader'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'
import { Banner, SegmentedControl } from '../../ui'

interface Props {
  budgetId: string
}

export function CashProjectionReport({ budgetId }: Props) {
  const chartHeight = useChartHeight(360)
  const [horizon, setHorizon] = useState<(typeof HORIZON_OPTIONS)[number]>(90)
  const { data, isLoading, isError, error, refetch } = useCashProjectionReport(budgetId, horizon)
  const { formatMoney, formatDate, formatDayMonth, formatMonthShort } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const captureRef = useRef<HTMLDivElement>(null)
  const runwaySpending = useReportStore((s) => s.runwaySpending)
  const runwayMoney = useReportStore((s) => s.runwayMoney)
  const setRunwaySpending = useReportStore((s) => s.setRunwaySpending)
  const setRunwayMoney = useReportStore((s) => s.setRunwayMoney)

  if (isLoading) {
    return <div className="report-loading">Loading...</div>
  }
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />

  const events = data?.events ?? []
  const startBalance = Number(data?.start_balance ?? 0)
  const warning = projectionWarning(data)

  const stopped = data?.if_income_stopped
  const option = stopped ? chosenStoppedOption(stopped, runwaySpending, runwayMoney) : undefined
  const statement = option ? runwayStatement(option, formatDate) : null
  const averaged = stopped
    ? monthRange(stopped.window_start, stopped.window_end, formatMonthShort)
    : null

  const stoppedDrawn = stoppedLineOnChart(data?.points ?? [], option?.line ?? [])
  const chartData = projectionRows(
    data?.points ?? [],
    formatDayMonth,
    stoppedDrawn ? option?.line : []
  )

  const endPoint = chartData[chartData.length - 1]
  const projectedBalance = endPoint?.p50 ?? startBalance
  const rangeP10 = endPoint?.p10 ?? startBalance
  const rangeP90 = endPoint?.p90 ?? startBalance

  return (
    <div className="report-section surface">
      <ReportHeader>
        <ReportTitle report="projection" />
        <ReportInfoButton title="Projection">
          <p>
            Where your cash balance lands <strong>if things carry on</strong>: your recent cash in
            and out — paychecks included — replayed on top of your scheduled transactions and
            subscriptions.
          </p>
          <p>
            Each simulated path copies stretches of your real history a few weeks at a time, so
            weekends and paydays keep their places. The <strong>solid line</strong> is the{' '}
            {MEDIAN_LABEL.toLowerCase()}: half the paths end above it, half below. The darker band
            holds the <strong>middle half</strong> of the paths (25–75%); the lighter band holds{' '}
            <strong>8 in 10</strong> (10–90%) — 1 in 10 ends below it, 1 in 10 above.
          </p>
          <p>
            The <strong>dashed line</strong> is the other question:{' '}
            <strong>if income stopped</strong> today, how long the money would last. It starts from
            the money you pick, with what your credit cards owe already paid, and falls by what a
            month costs on the spending you pick — the average of{' '}
            {averaged ?? 'the last three complete months'}, the months the Essentials figure reads.{' '}
            <strong>Checking</strong> is the cash in your budget’s accounts;{' '}
            <strong>+ Emergency fund</strong> adds what your emergency fund holds outside the budget
            (envelopes are already in the cash); <strong>+ Savings accounts</strong> adds the
            off-budget savings accounts that hold cash, and the emergency fund’s own — not a 401k,
            an IRA or a brokerage account, which you cannot spend next month without selling. The
            Overview’s <strong>Runway</strong> card is this figure at Essentials and the emergency
            fund. When the line would start more than twice as high as the projection reaches, it is
            left off the chart — it would flatten the bands to a stripe — and its card says so.
          </p>
          <ReportScopeNote report="projection" />
        </ReportInfoButton>
        <SegmentedControl
          label="Horizon"
          size="sm"
          value={String(horizon)}
          onValueChange={(v) => setHorizon(Number(v) as typeof horizon)}
          options={HORIZON_OPTIONS.map((h) => ({ value: String(h), label: `${h}d` }))}
        />
        <div className="ms-auto">
          <ReportExportButton
            reportId="projection"
            getRows={() => data?.points.map((p) => ({ ...p })) ?? []}
            captureRef={captureRef}
          />
        </div>
      </ReportHeader>

      <div ref={captureRef} className="report-capture">
        <ReportPeriod start={data?.points[0]?.date} end={data?.points.at(-1)?.date} />

        {/* A 1 in 10 chance is worth saying, not worth alarm: info, not warning. */}
        {warning && (
          <Banner
            tone={warning.kind === 'possible' ? 'info' : 'warning'}
            className="projection-warning"
          >
            {warning.lead} {formatMoney(0)} by <strong>{formatDate(warning.date)}</strong>
          </Banner>
        )}

        <MetricRow>
          <MetricCard label="Current Balance" value={formatMoney(startBalance)} />
          <MetricCard
            label={`Projected (${horizon}d)`}
            value={formatMoney(projectedBalance)}
            sub={`8 in 10: ${formatMoney(rangeP10)} – ${formatMoney(rangeP90)}`}
          />
          {option && statement && (
            <MetricCard
              label={STOPPED_LABEL}
              value={statement.value}
              sub={
                <>
                  {statement.detail}
                  <span className="cash-projection__sub-line">{runwayBasis(option)}</span>
                  {!stoppedDrawn && option.line.length > 0 && (
                    <span className="cash-projection__sub-line">{STOPPED_OFF_CHART_NOTE}</span>
                  )}
                </>
              }
              warning={statement.gone}
            />
          )}
        </MetricRow>

        {stopped && (
          <div className="cash-projection__pickers">
            <span className="cash-projection__pickers-title">{STOPPED_LABEL}</span>
            <div className="cash-projection__picker">
              <span className="cash-projection__picker-label" aria-hidden>
                Spending
              </span>
              <SegmentedControl
                label="Spending"
                size="sm"
                value={option?.spending ?? ''}
                onValueChange={(v) =>
                  setRunwaySpending(v as (typeof RUNWAY_SPENDING_OPTIONS)[number]['value'])
                }
                options={RUNWAY_SPENDING_OPTIONS.map((o) => ({
                  value: o.value,
                  label: o.label,
                  disabled: !spendingAvailable(stopped, o.value),
                  title: spendingAvailable(stopped, o.value) ? undefined : 'Nothing tagged yet',
                }))}
              />
            </div>
            <div className="cash-projection__picker">
              <span className="cash-projection__picker-label" aria-hidden>
                Money
              </span>
              <SegmentedControl
                label="Money"
                size="sm"
                value={option?.money ?? ''}
                onValueChange={(v) =>
                  setRunwayMoney(v as (typeof RUNWAY_MONEY_OPTIONS)[number]['value'])
                }
                options={RUNWAY_MONEY_OPTIONS.map((o) => ({
                  value: o.value,
                  label: o.label,
                  disabled: !moneyAvailable(stopped, o.value),
                  title: moneyAvailable(stopped, o.value) ? undefined : 'No emergency fund chosen',
                }))}
              />
            </div>
          </div>
        )}

        {chartData.length === 0 ? (
          <div className="reports-empty">No projection data available.</div>
        ) : (
          <ResponsiveContainer width="100%" height={chartHeight}>
            <ComposedChart data={chartData} margin={{ top: 8, right: 20, left: 0, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
              <XAxis
                dataKey="date"
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                interval={Math.floor(chartData.length / 8)}
              />
              <YAxis
                tickFormatter={moneyAxis.tickFormatter}
                tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                width={moneyAxis.width}
              />
              {warning && <ReferenceLine y={0} stroke="var(--color-negative)" strokeWidth={1} />}
              <Tooltip
                content={({ active, payload, label }) => (
                  <ChartTooltip
                    active={active}
                    payload={
                      payload?.length
                        ? projectionTooltipEntries(payload[0].payload as ProjectionRow)
                        : []
                    }
                    label={String(label ?? '')}
                    formatter={formatMoney}
                  />
                )}
                offset={16}
                isAnimationActive={false}
              />
              {/* Range areas: each band is its own [low, high], unstacked, so the
                shading is the band and the axis spans the real values. */}
              <Area
                type="monotone"
                dataKey="outer"
                name={PROJECTION_BANDS.outer.label}
                stroke="none"
                fill="var(--accent-color)"
                fillOpacity={PROJECTION_BANDS.outer.fillOpacity}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="inner"
                name={PROJECTION_BANDS.inner.label}
                stroke="none"
                fill="var(--accent-color)"
                fillOpacity={PROJECTION_BANDS.inner.fillOpacity}
                isAnimationActive={false}
              />
              {/* Two served points joined straight: a burn-down at a fixed
                pace is a line, and "linear" keeps recharts from bending it. */}
              {stoppedDrawn && (
                <Line
                  type="linear"
                  dataKey="stopped"
                  name={STOPPED_LABEL}
                  stroke="var(--text-muted)"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              )}
              <Line
                type="monotone"
                dataKey="p50"
                name={MEDIAN_LABEL}
                stroke="var(--accent-color)"
                strokeWidth={2}
                dot={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}

        {chartData.length > 0 && (
          <div className="chart-key">
            {[PROJECTION_BANDS.inner, PROJECTION_BANDS.outer].map((band) => (
              <span key={band.label} className="chart-key__item">
                <span
                  className="chart-key__swatch"
                  style={{ background: 'var(--accent-color)', opacity: band.swatchOpacity }}
                />
                {band.label}
              </span>
            ))}
            <span className="chart-key__item">
              <span
                className="chart-key__swatch chart-key__swatch--line"
                style={{ background: 'var(--accent-color)' }}
              />
              {MEDIAN_LABEL}
            </span>
            {stoppedDrawn && (
              <span className="chart-key__item">
                <span
                  className="chart-key__swatch chart-key__swatch--line"
                  style={{ background: 'var(--text-muted)' }}
                />
                {STOPPED_LABEL}
              </span>
            )}
          </div>
        )}

        {events.length > 0 && (
          <div className="projection-events">
            <h3 className="projection-events__title">Upcoming Events (next 30 days)</h3>
            <div className="projection-events__list">
              {events.map((e, i) => (
                <div key={i} className="projection-event">
                  <Calendar size={14} className="projection-event__icon" />
                  <span className="projection-event__date">{formatDayMonth(e.date)}</span>
                  <span className="projection-event__payee">{e.payee}</span>
                  <span
                    className={`projection-event__amount ${e.amount >= 0 ? 'projection-event__amount--positive' : ''}`}
                  >
                    {formatMoney(e.amount)}
                  </span>
                  <span
                    className={`projection-event__source projection-event__source--${e.source}`}
                  >
                    {e.source}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
