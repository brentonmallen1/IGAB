import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { RUNNING_MONTH_OPACITY } from '../../../utils/reportMonths'
import { spentBars, type SpentBar, type SpentRow } from './assignedSpentView'
import { FLOW_COLORS } from '../charts/chartColors'
import { ChartLegend } from '../charts/ChartLegend'
import { ChartTooltip } from '../charts/ChartTooltip'

const LEGEND = [
  { id: 'spent', name: 'Spent', color: FLOW_COLORS.spent },
  { id: 'over', name: 'Spent, envelope overspent', color: FLOW_COLORS.overspent },
  { id: 'assigned', name: 'Assigned', color: FLOW_COLORS.assigned },
  { id: 'available', name: 'Available', color: FLOW_COLORS.available },
]

/**
 * What an envelope was given against what went out of it, period by period:
 * the bars are what was spent, red where the envelope ran out, a mark for
 * what was assigned and a line for what was available after it. The line is
 * what tells an envelope saving for a large purchase from one overspent: it
 * climbs until the purchase, then drops.
 */
export function AssignedSpentChart({
  rows,
  height,
  tickFormatter,
}: {
  rows: SpentRow[]
  height: number
  tickFormatter?: (key: string) => string
}) {
  const { formatMoney } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const isMobile = useIsMobile()
  // Half the width of the Assigned mark: a little past the bar's own edge,
  // and never into the next bar's on a narrow screen.
  const reach = isMobile ? Math.max(3, Math.floor(130 / Math.max(rows.length, 1))) : 18
  const cells = rows.map((r) => (
    <Cell key={r.key} fillOpacity={r.partial ? RUNNING_MONTH_OPACITY : 1} />
  ))

  return (
    <div className="flex flex-col gap-sm">
      <ChartLegend series={LEGEND} />
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart
          data={spentBars(rows)}
          margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
          // A month whose refunds beat its spending draws below the line.
          stackOffset="sign"
        >
          <CartesianGrid vertical={false} stroke="var(--edge)" />
          <XAxis
            dataKey="key"
            tickFormatter={tickFormatter}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
            minTickGap={8}
          />
          <YAxis
            {...moneyAxis}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            content={({ active, payload }) => {
              const bar = payload?.[0]?.payload as SpentBar | undefined
              return (
                <ChartTooltip
                  active={active && !!bar}
                  label={bar?.label ?? ''}
                  payload={bar ? tooltipRows(bar) : []}
                  showTotal={false}
                  formatter={formatMoney}
                />
              )
            }}
            cursor={{ fill: 'var(--edge)' }}
            isAnimationActive={false}
          />
          <Bar
            dataKey="within"
            stackId="spent"
            fill={FLOW_COLORS.spent}
            maxBarSize={28}
            isAnimationActive={false}
          >
            {cells}
          </Bar>
          <Bar
            dataKey="overPart"
            stackId="spent"
            fill={FLOW_COLORS.overspent}
            maxBarSize={28}
            isAnimationActive={false}
          >
            {cells}
          </Bar>
          <Line
            dataKey="assigned"
            stroke={FLOW_COLORS.assigned}
            strokeWidth={0}
            activeDot={false}
            isAnimationActive={false}
            dot={({ cx, cy, index }: { cx?: number; cy?: number; index?: number }) => (
              <line
                key={index}
                x1={(cx ?? 0) - reach}
                x2={(cx ?? 0) + reach}
                y1={cy}
                y2={cy}
                stroke={FLOW_COLORS.assigned}
                strokeWidth={3}
              />
            )}
          />
          <Line
            type="linear"
            dataKey="available"
            stroke={FLOW_COLORS.available}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}

function tooltipRows(b: SpentBar) {
  return [
    { name: 'Assigned', value: b.assigned, color: FLOW_COLORS.assigned },
    { name: 'Spent', value: b.spent, color: FLOW_COLORS.spent },
    ...(b.over > 0 ? [{ name: 'Over by', value: b.over, color: FLOW_COLORS.overspent }] : []),
    ...(b.available === null
      ? []
      : [{ name: 'Available', value: b.available, color: FLOW_COLORS.available }]),
  ]
}
