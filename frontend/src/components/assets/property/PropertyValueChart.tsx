import { useMemo, useState } from 'react'
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { BlendMethod, PropertyReadings, ValuePoint } from '../../../api/propertyValues'
import { BLEND_METHODS } from '../../../api/propertyValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { ChartTooltip } from '../../reports/charts/ChartTooltip'
import { COLOR_NET, chartColor } from '../../reports/charts/chartColors'
import { Button, SegmentedControl, cn } from '../../ui'
import {
  BLEND_KEY,
  BLEND_LABEL,
  CHART_RANGES,
  MARKER_LABEL,
  RECORDED_KEY,
  chartRows,
  dayToTime,
  estimatorSlot,
  eventMarkers,
  markerRows,
  rangeStart,
  rangeTicks,
  timeToDay,
  valueSeries,
  type ChartRange,
} from './propertyView'

const DAY_MS = 86_400_000
/** How faint an estimator's line is until it is pointed at: the blended
 *  line is the figure, the five are its evidence. */
const RESTING_OPACITY = 0.3
const MARKER_ROW_PX = 12

interface Props {
  readings: PropertyReadings
  /** The value register, any order: the recorded line. */
  recorded: ValuePoint[]
  /** The served estimator order (settings' `estimator_labels`). */
  order: string[]
  today: string
}

/**
 * A house's value as the estimators see it, and as it was recorded.
 *
 * Every estimator is its own thin line, dimmed until its chip or the line is
 * pointed at, so the blend stands out: the budget's chosen blend in the
 * accent, solid, and the other blend in the accent, dashed — the gap between
 * them is how far one model sits from the pack. The register's own points
 * are a step line in the text colour, starting where tracking began (the
 * ten-year backfill reaches the estimators' lines only). Listed, pending,
 * sold and removed are marked where they happened.
 */
export function PropertyValueChart({ readings, recorded, order, today }: Props) {
  const { formatMoney, formatDate, formatMonthShort } = useFormatters()
  const moneyAxis = useMoneyAxis()
  const [range, setRange] = useState<ChartRange>('5y')
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [pointed, setPointed] = useState<string | null>(null)

  const from = rangeStart(today, range)
  const series = useMemo(() => valueSeries(readings, order), [readings, order])
  const rows = useMemo(
    () => chartRows(series, readings.blends, recorded, from),
    [series, readings.blends, recorded, from]
  )
  const ticks = useMemo(() => rangeTicks(from, today, range), [from, today, range])
  const markers = useMemo(
    () => eventMarkers(readings.details?.price_history ?? [], from),
    [readings.details, from]
  )
  // A label is about a tenth of a desktop chart wide and a fifth of a
  // phone's; closer than that, the next one takes the row below.
  const isMobile = useIsMobile()
  const markerRow = markerRows(markers, (dayToTime(today) - dayToTime(from)) / (isMobile ? 5 : 10))
  const topMargin = 8 + MARKER_ROW_PX * (markers.length ? 1 + Math.max(...markerRow) : 0)

  const chosen = readings.blend
  const toggle = (estimator: string) =>
    setHidden((prev) => {
      const next = new Set(prev)
      if (next.has(estimator)) next.delete(estimator)
      else next.add(estimator)
      return next
    })

  if (rows.length < 2) return null

  return (
    <figure className="m-0 flex flex-col gap-sm" aria-label="Estimated value over time">
      <div className="flex items-center gap-sm">
        <span className="text-sm font-semibold text-fg">Estimated value</span>
        <SegmentedControl
          className="ms-auto"
          size="sm"
          label="Chart period"
          value={range}
          onValueChange={setRange}
          options={CHART_RANGES.map((r) => ({ value: r.value, label: r.label }))}
        />
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart data={rows} margin={{ top: topMargin, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[dayToTime(from), dayToTime(today) + DAY_MS]}
            ticks={ticks}
            tickFormatter={(t: number) =>
              range === '1y' ? formatMonthShort(timeToDay(t)) : timeToDay(t).slice(0, 4)
            }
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
          {markers.map((m, i) => (
            <ReferenceLine
              key={`${m.date}-${m.kind}`}
              x={m.t}
              stroke="var(--text-muted)"
              strokeDasharray="2 3"
              label={{
                value: MARKER_LABEL[m.kind],
                position: 'top',
                offset: 4 + MARKER_ROW_PX * markerRow[i],
                fill: 'var(--text-secondary)',
                fontSize: 10,
              }}
            />
          ))}
          {series.map((s) => {
            const lit = pointed === s.estimator
            return (
              <Line
                key={s.estimator}
                dataKey={s.estimator}
                name={s.label}
                type="monotone"
                stroke={chartColor(estimatorSlot(s.estimator, order))}
                strokeWidth={lit ? 2 : 1.5}
                strokeOpacity={lit ? 1 : RESTING_OPACITY}
                hide={hidden.has(s.estimator)}
                dot={false}
                activeDot={{ r: 3 }}
                connectNulls
                isAnimationActive={false}
                onMouseEnter={() => setPointed(s.estimator)}
                onMouseLeave={() => setPointed(null)}
              />
            )
          })}
          {BLEND_METHODS.map((m) => (
            <Line
              key={m}
              dataKey={BLEND_KEY[m]}
              name={m === chosen ? `${BLEND_LABEL[m]} (recorded)` : BLEND_LABEL[m]}
              type="monotone"
              stroke={COLOR_NET}
              strokeWidth={m === chosen ? 3 : 1.5}
              strokeDasharray={m === chosen ? undefined : '6 4'}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
          ))}
          <Line
            dataKey={RECORDED_KEY}
            name="In the register"
            type="stepAfter"
            stroke="var(--text-primary)"
            strokeWidth={1.5}
            dot={{ r: 2.5 }}
            connectNulls
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>

      <ul
        aria-label="Sources"
        className="m-0 flex list-none flex-wrap gap-x-lg gap-y-xs p-0 text-xs text-fg-secondary"
      >
        {series.map((s) => {
          const off = hidden.has(s.estimator)
          return (
            <li key={s.estimator}>
              {/* The entry is the control: pointing at it lights its line,
                  pressing it hides or shows the line. Quiet on purpose — the
                  blend is the figure; a checkbox beside each was noise. */}
              <Button
                variant="link"
                size="sm"
                className={cn(
                  'gap-xs font-normal text-fg-secondary hover:not-disabled:text-fg hover:not-disabled:no-underline',
                  off && 'text-fg-muted line-through'
                )}
                aria-label={off ? `${s.label}, hidden — show` : `${s.label} — hide`}
                onClick={() => toggle(s.estimator)}
                onMouseEnter={() => setPointed(s.estimator)}
                onMouseLeave={() => setPointed(null)}
                onFocus={() => setPointed(s.estimator)}
                onBlur={() => setPointed(null)}
              >
                <Swatch
                  color={off ? 'var(--text-muted)' : chartColor(estimatorSlot(s.estimator, order))}
                />
                {s.label}
              </Button>
            </li>
          )
        })}
      </ul>
      <ul className="m-0 flex list-none flex-wrap gap-x-lg gap-y-xs p-0 text-xs text-fg-secondary">
        {BLEND_METHODS.map((m: BlendMethod) => (
          <li key={m} className="flex items-center gap-xs">
            <Swatch color={COLOR_NET} dashed={m !== chosen} thick={m === chosen} />
            {BLEND_LABEL[m]} of the sources{m === chosen ? ' — recorded' : ''}
          </li>
        ))}
        <li className="flex items-center gap-xs">
          <Swatch color="var(--text-primary)" />
          In the register
        </li>
      </ul>
    </figure>
  )
}

/** A line sample in a key: SVG attributes, so the colour stays a token. */
function Swatch({ color, dashed, thick }: { color: string; dashed?: boolean; thick?: boolean }) {
  return (
    <svg aria-hidden width="16" height="6" viewBox="0 0 16 6" className="shrink-0">
      <line
        x1="0"
        y1="3"
        x2="16"
        y2="3"
        stroke={color}
        strokeWidth={thick ? 3 : 2}
        strokeDasharray={dashed ? '4 3' : undefined}
      />
    </svg>
  )
}
