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
import { useChartHeight } from '../../../hooks/useChartHeight'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { useReportStore } from '../../../stores/reportStore'
import type { DispensableReport } from '../../../types'
import { reportMonthLabel, RUNNING_MONTH_OPACITY } from '../../../utils/reportMonths'
import { Button, Table, TableCell, TableHeaderCell, TableRow } from '../../ui'
import { CHART_COLORS, COLOR_NEGATIVE, COLOR_NET } from '../charts/chartColors'
import { ChartLegend } from '../charts/ChartLegend'
import { ChartTooltip } from '../charts/ChartTooltip'
import { periodBars, periods, type Period, type PeriodBar } from './dispensableView'

/** The text color: the theme's blue is the Spent bars', and a mark in it
 *  disappears where it crosses one. */
const ASSIGNED_COLOR = 'var(--text-primary)'

const LEGEND = [
  { id: 'spent', name: 'Spent', color: CHART_COLORS[0] },
  { id: 'over', name: 'Spent, envelope overspent', color: COLOR_NEGATIVE },
  { id: 'assigned', name: 'Assigned', color: ASSIGNED_COLOR },
  { id: 'available', name: 'Available', color: COLOR_NET },
]

/**
 * The range month by month (by year when it is long): the bars are what was
 * spent, red where the envelopes ran out, a mark for what was assigned and a
 * line for what was available after it. The line is what tells an envelope
 * saving for a large purchase from one overspent: it climbs until the
 * purchase, then drops. The table is the same figures, and adds up to the
 * ones at the top of the page.
 */
export function OverviewTab({ data, tag }: { data: DispensableReport; tag: string }) {
  const { formatMoney, formatMonthShort } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const chartHeight = useChartHeight(240)
  const isMobile = useIsMobile()
  const setDrillDown = useReportStore((s) => s.setDrillDown)

  const rows = periods(data)
  const byYear = rows[0]?.kind === 'year'
  const label = (p: Period) =>
    p.kind === 'month'
      ? reportMonthLabel(p.key, p.partial, formatMonthShort)
      : `${p.key}${p.partial ? ' so far' : ''}`
  // Half the width of the Assigned mark: a little past the bar's own edge,
  // and never into the next bar's on a narrow screen.
  const reach = isMobile ? Math.max(3, Math.floor(130 / Math.max(rows.length, 1))) : 18
  const title = byYear ? 'Year by year' : 'Month by month'

  return (
    <div className="flex flex-col gap-md">
      <h3 className="m-0 text-base font-semibold text-fg">{title}</h3>
      {rows.length > 1 && (
        <div className="flex flex-col gap-sm">
          <ChartLegend series={LEGEND} active={null} onHover={() => {}} />
          <ResponsiveContainer width="100%" height={chartHeight}>
            <ComposedChart
              data={periodBars(rows)}
              margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              // A month whose refunds beat its spending draws below the line.
              stackOffset="sign"
            >
              <CartesianGrid vertical={false} stroke="var(--edge)" />
              <XAxis
                dataKey="key"
                tickFormatter={byYear ? undefined : formatMonthShort}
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
                  const p = payload?.[0]?.payload as PeriodBar | undefined
                  return (
                    <ChartTooltip
                      active={active && !!p}
                      label={p ? label(p) : ''}
                      payload={p ? tooltipRows(p) : []}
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
                fill={CHART_COLORS[0]}
                maxBarSize={28}
                isAnimationActive={false}
              >
                {rows.map((p) => (
                  <Cell key={p.key} fillOpacity={p.partial ? RUNNING_MONTH_OPACITY : 1} />
                ))}
              </Bar>
              <Bar
                dataKey="overPart"
                stackId="spent"
                fill={COLOR_NEGATIVE}
                maxBarSize={28}
                isAnimationActive={false}
              >
                {rows.map((p) => (
                  <Cell key={p.key} fillOpacity={p.partial ? RUNNING_MONTH_OPACITY : 1} />
                ))}
              </Bar>
              <Line
                dataKey="assigned"
                stroke={ASSIGNED_COLOR}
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
                    stroke={ASSIGNED_COLOR}
                    strokeWidth={3}
                  />
                )}
              />
              <Line
                type="linear"
                dataKey="left"
                stroke={COLOR_NET}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
      <Table
        label={title}
        head={
          <>
            <TableHeaderCell>{byYear ? 'Year' : 'Month'}</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Assigned
            </TableHeaderCell>
            <TableHeaderCell align="end">Spent</TableHeaderCell>
            <TableHeaderCell align="end">Available</TableHeaderCell>
            <TableHeaderCell align="end">Over by</TableHeaderCell>
            <TableHeaderCell align="end" className="phone:hidden">
              Purchases
            </TableHeaderCell>
          </>
        }
      >
        {[...rows].reverse().map((p) => (
          <TableRow key={p.key}>
            <TableCell className="whitespace-nowrap">
              <Button
                variant="link"
                size="sm"
                onClick={() =>
                  setDrillDown({
                    kind: 'month',
                    label: `${label(p)} · ${tag}`,
                    scope: 'leaf',
                    dispensable: true,
                    startDate: p.start,
                    endDate: p.end,
                  })
                }
              >
                {label(p)}
              </Button>
              {p.estimated && <span className="ms-xs text-xs text-fg-muted">estimated</span>}
            </TableCell>
            <TableCell align="end" className="phone:hidden">
              {formatMoney(p.assigned)}
            </TableCell>
            <TableCell align="end">{formatMoney(p.total)}</TableCell>
            <TableCell align="end">{formatMoney(p.left)}</TableCell>
            <OverCell over={p.over} money={formatMoney} />
            <TableCell align="end" className="phone:hidden">
              {p.purchases}
            </TableCell>
          </TableRow>
        ))}
        {rows.length > 1 && (
          <TableRow className="font-semibold">
            <TableCell>Total</TableCell>
            <TableCell align="end" className="phone:hidden">
              {formatMoney(data.assigned)}
            </TableCell>
            <TableCell align="end">{formatMoney(data.current.total)}</TableCell>
            <TableCell align="end">{formatMoney(data.left)}</TableCell>
            <OverCell over={data.over} money={formatMoney} />
            <TableCell align="end" className="phone:hidden">
              {data.current.purchases}
            </TableCell>
          </TableRow>
        )}
      </Table>
    </div>
  )
}

/** What the envelopes went short by, in red; a dash when they did not. */
export function OverCell({ over, money }: { over: number; money: (n: number) => string }) {
  return (
    <TableCell align="end" className={over > 0 ? 'text-negative' : 'text-fg-muted'}>
      {over > 0 ? money(over) : '—'}
    </TableCell>
  )
}

function tooltipRows(p: PeriodBar) {
  return [
    { name: 'Assigned', value: p.assigned, color: ASSIGNED_COLOR },
    { name: 'Spent', value: p.total, color: CHART_COLORS[0] },
    ...(p.over > 0 ? [{ name: 'Over by', value: p.over, color: COLOR_NEGATIVE }] : []),
    { name: 'Available', value: p.left, color: COLOR_NET },
  ]
}
