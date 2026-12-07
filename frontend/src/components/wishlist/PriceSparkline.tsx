import { Line, LineChart, ResponsiveContainer, YAxis } from 'recharts'
import type { PageReading } from '../../api/wishlist'
import { toISODate } from '../../utils/dates'
import { priceHistorySummary } from './wishCopy'
import { sparklinePoints } from './wishlistView'

interface Props {
  readings: PageReading[]
  money: (amount: number) => string
  dayMonth: (iso: string) => string
}

/**
 * The price of one over the readings kept of it, labelled so it reads on its
 * own: what it is ("Price of one, last 6 checks"), what it did ("Down from
 * $69.50", "No change in 6 checks"), its high and low at the right edge and
 * its first and last days underneath. A flat line with nothing beside it
 * read as a chart that had failed to draw.
 *
 * One grey line: a price is a fact, not a state. The dot is the latest
 * reading.
 */
export function PriceSparkline({ readings, money, dayMonth }: Props) {
  const points = sparklinePoints(readings)
  if (points.length < 2) return null
  const prices = points.map((p) => p.price)
  const high = Math.max(...prices)
  const low = Math.min(...prices)
  const flat = high === low
  const first = dayMonth(toISODate(new Date(points[0].at)))
  const last = dayMonth(toISODate(new Date(points.at(-1)!.at)))
  const summary = priceHistorySummary(points, money, first)
  const title = `Price of one, last ${points.length} checks`
  return (
    <figure className="m-0 flex flex-col gap-xs">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-md">
        <span className="text-sm font-semibold text-fg">{title}</span>
        <span className="text-sm text-fg-secondary">{summary}</span>
      </figcaption>
      <div className="flex items-stretch gap-sm">
        <div role="img" aria-label={`${title}: ${summary}`} className="h-tap min-w-0 flex-1">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 6, right: 6, bottom: 6, left: 4 }}>
              <YAxis
                hide
                tickFormatter={money}
                domain={flat ? [low * 0.9, high * 1.1] : ['dataMin', 'dataMax']}
              />
              <Line
                type="stepAfter"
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
        <div
          aria-hidden
          className={`flex flex-col text-xs text-fg-muted tabular-nums ${flat ? 'justify-center' : 'justify-between'}`}
        >
          {flat ? (
            <span>{money(low)}</span>
          ) : (
            <>
              <span>{money(high)}</span>
              <span>{money(low)}</span>
            </>
          )}
        </div>
      </div>
      <div aria-hidden className="flex justify-between text-xs text-fg-muted">
        <span>{first}</span>
        <span>{last}</span>
      </div>
    </figure>
  )
}
