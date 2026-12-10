import { useMemo } from 'react'
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { ValuePoint } from '../../../api/propertyValues'
import type { RangePoint } from '../../../api/vehicleValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { timeToDay } from '../../../utils/dates'
import { ChartTooltip } from '../../reports/charts/ChartTooltip'
import { BandSwatch, LineSwatch } from '../valueOnline/LineSwatch'
import { COLOR_NET } from '../../reports/charts/chartColors'
import { BAND_KEY, BEST_KEY, LOW_KEY, RECORDED_KEY, carChartRows } from './vehicleView'

/** How strongly the low–high band is filled: there to be read through. */
const BAND_OPACITY = 0.18

interface Props {
  range: RangePoint[]
  /** The value register, any order: the recorded line. */
  recorded: ValuePoint[]
}

/**
 * A car's value as CarAPI reads it: the best case as the accent line over
 * a shaded band down to the lower figure — the band is how far CarAPI's two
 * figures sit apart, the error bars on the best case — and the register as
 * a step line in the text colour, which is what net worth counts. There is
 * no history before the first check: CarAPI serves today's figure only.
 */
export function VehicleValueChart({ range, recorded }: Props) {
  const { formatMoney, formatDate, formatMonthShort } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const rows = useMemo(() => carChartRows(range, recorded), [range, recorded])

  if (rows.length < 2) return null

  return (
    <figure className="m-0 flex flex-col gap-sm" aria-label="Value over time">
      <span className="text-sm font-semibold text-fg">Value over time</span>
      <ResponsiveContainer width="100%" height={260}>
        <ComposedChart data={rows} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={['dataMin', 'dataMax']}
            tickFormatter={(t: number) => formatMonthShort(timeToDay(t))}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
          />
          <YAxis
            {...moneyAxis}
            domain={['auto', 'auto']}
            tick={{ fontSize: 11, fill: 'var(--text-muted)' }}
          />
          <Tooltip
            content={
              <ChartTooltip
                formatter={formatMoney}
                labelFormatter={(label) => formatDate(timeToDay(Number(label)))}
              />
            }
            offset={16}
            isAnimationActive={false}
          />
          <Area
            dataKey={BAND_KEY}
            name="Range"
            stroke="none"
            fill={COLOR_NET}
            fillOpacity={BAND_OPACITY}
            tooltipType="none"
            connectNulls
            isAnimationActive={false}
          />
          <Line
            dataKey={LOW_KEY}
            name="Low"
            stroke={COLOR_NET}
            strokeWidth={1}
            strokeOpacity={0.5}
            dot={false}
            connectNulls
            isAnimationActive={false}
          />
          <Line
            dataKey={BEST_KEY}
            name="Best case"
            stroke={COLOR_NET}
            strokeWidth={2.5}
            dot={{ r: 2.5 }}
            connectNulls
            isAnimationActive={false}
          />
          <Line
            dataKey={RECORDED_KEY}
            name="In the register"
            type="stepAfter"
            stroke="var(--text-primary)"
            strokeWidth={1.5}
            dot={{ r: 2 }}
            connectNulls
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <ul className="m-0 flex list-none flex-wrap gap-x-lg gap-y-xs p-0 text-xs text-fg-secondary">
        <li className="flex items-center gap-xs">
          <LineSwatch color={COLOR_NET} thick />
          Best case — recorded
        </li>
        <li className="flex items-center gap-xs">
          <BandSwatch color={COLOR_NET} opacity={BAND_OPACITY} />
          Range of CarAPI’s figures
        </li>
        <li className="flex items-center gap-xs">
          <LineSwatch color="var(--text-primary)" />
          In the register
        </li>
      </ul>
    </figure>
  )
}
