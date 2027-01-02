import { useRef } from 'react'
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useBurnRateReport } from '../../../api/reports'
import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { ReportErrorState } from '../ReportErrorState'
import { ChartLegend } from './ChartLegend'
import { ChartTooltip } from './ChartTooltip'
import { FLOW_COLORS } from './chartColors'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportInfoButton, ReportScopeNote, SpendingClassNote } from '../ReportInfoButton'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ReportRangeSelect } from './rangeSelect'
import { burnChangeLine, PRIOR_SERIES, RECENT_SERIES } from './burnRateView'
import { useReportMonths } from '../../../stores/reportStore'
import { ReportHeader } from '../ReportHeader'
import { ReportPeriod } from '../shared/ReportPeriod'
import { ReportTitle } from '../shared/ReportTitle'

interface Props {
  budgetId: string
}

export function BurnRateReport({ budgetId }: Props) {
  const chartHeight = useChartHeight(320)
  const { formatMoney, formatMonthShort } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const months = useReportMonths()
  const { data, isLoading, isError, error, refetch } = useBurnRateReport(budgetId, months)
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />

  const points = data?.points ?? []
  const latest = points[points.length - 1]

  const chartData = points.map((p) => ({
    date: formatMonthShort(p.date),
    [RECENT_SERIES]: p.rolling_30,
    [PRIOR_SERIES]: p.prior_60,
  }))

  return (
    <div className="report-section surface">
      <ReportHeader>
        <ReportTitle report="burn-rate" />
        <ReportInfoButton title="Burn Rate">
          <p>
            Each point is your spending over the <strong>30 days</strong> ending on that month’s
            last day beside the <strong>60 days before them</strong>, averaged per 30 days. The
            picker&apos;s months are complete months; this month&apos;s point, and the cards, end{' '}
            <strong>yesterday</strong> — today&apos;s transactions are rarely all in yet. Refunds
            count against the spending they return.
          </p>
          <p>
            The two windows share no day, so a change in the last 30 days shows as a gap between the
            lines instead of being averaged into both. The solid line above the dashed one means
            spending has picked up; below it, slowed down.
          </p>
          <ReportScopeNote report="burn-rate" />
          <SpendingClassNote />
        </ReportInfoButton>
        <p className="report-section__subtitle">Last 30 days against the 60 before them</p>
        <div className="flex-row ms-auto">
          <ReportRangeSelect />
          <ReportExportButton
            reportId="burn-rate"
            getRows={() =>
              points.map((p) => ({
                date: p.date,
                rolling_30: p.rolling_30,
                prior_60: p.prior_60,
              }))
            }
            captureRef={captureRef}
          />
        </div>
      </ReportHeader>

      <div ref={captureRef} className="report-capture">
        <ReportPeriod start={points[0]?.date} end={points.at(-1)?.date} />
        {latest && (
          <MetricRow>
            <MetricCard
              label="Current 30-Day Burn"
              value={formatMoney(latest.rolling_30)}
              sub={burnChangeLine(latest.rolling_30, latest.prior_60)}
            />
            <MetricCard
              label="Prior 60 Days"
              value={formatMoney(latest.prior_60)}
              sub="Averaged per 30 days"
            />
          </MetricRow>
        )}

        {chartData.length === 0 ? (
          <div className="reports-empty">No spending data available.</div>
        ) : (
          <>
            <ResponsiveContainer width="100%" height={chartHeight}>
              <LineChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} />
                <YAxis
                  tickFormatter={moneyAxis.tickFormatter}
                  tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
                  width={moneyAxis.width}
                />
                <Tooltip
                  content={<ChartTooltip showTotal={false} formatter={formatMoney} />}
                  offset={16}
                  isAnimationActive={false}
                />
                <Line
                  type="monotone"
                  dataKey={RECENT_SERIES}
                  stroke={FLOW_COLORS.spent}
                  strokeWidth={2}
                  dot={{ r: 3 }}
                />
                <Line
                  type="monotone"
                  dataKey={PRIOR_SERIES}
                  stroke={FLOW_COLORS.earlier}
                  strokeWidth={2}
                  strokeDasharray="6 3"
                  dot={{ r: 3 }}
                />
              </LineChart>
            </ResponsiveContainer>
            <ChartLegend
              series={[
                { id: 'recent', name: RECENT_SERIES, color: FLOW_COLORS.spent },
                { id: 'prior', name: PRIOR_SERIES, color: FLOW_COLORS.earlier },
              ]}
            />
          </>
        )}
      </div>
    </div>
  )
}
