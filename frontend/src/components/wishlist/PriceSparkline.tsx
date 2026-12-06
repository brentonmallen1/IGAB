import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts'
import type { PageReading } from '../../api/wishlist'
import { sparklinePoints } from './wishlistView'

interface Props {
  readings: PageReading[]
  money: (amount: number) => string
}

/**
 * The item's price over the readings kept of it: one grey line, no axes, no
 * legend — how it has moved, at a glance, under "Price now". Grey because a
 * price is a fact; the dot marks the latest reading.
 */
export function PriceSparkline({ readings, money }: Props) {
  const points = sparklinePoints(readings)
  if (points.length < 2) return null
  const first = points[0].price
  const last = points.at(-1)!.price
  const said =
    first === last
      ? `Price over ${points.length} readings: ${money(last)} each time`
      : `Price over ${points.length} readings: from ${money(first)} to ${money(last)}`
  return (
    <div role="img" aria-label={said} className="h-xl w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 4, right: 4, bottom: 4, left: 4 }}>
          <YAxis hide domain={['dataMin', 'dataMax']} tickFormatter={money} />
          <Line
            type="monotone"
            dataKey="price"
            stroke="var(--text-muted)"
            strokeWidth={2}
            isAnimationActive={false}
            dot={(p: { cx?: number; cy?: number; index?: number }) =>
              p.index === points.length - 1 ? (
                <circle
                  key="last"
                  cx={p.cx}
                  cy={p.cy}
                  r={3.5}
                  fill="var(--text-primary)"
                  stroke="none"
                />
              ) : (
                <g key={p.index} />
              )
            }
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
