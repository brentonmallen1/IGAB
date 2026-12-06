import { useRef, useState } from 'react'
import { useWishlistReport } from '../../../api/reports'
import { useFormatters } from '../../../hooks/useFormatters'
import type { WishlistRange } from '../../../types'
import { SegmentedControl } from '../../ui'
import { ReportErrorState } from '../ReportErrorState'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportInfoButton } from '../ReportInfoButton'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ReportHeader } from '../ReportHeader'

interface Props {
  budgetId: string
}

const RANGES = [
  { value: 'year' as const, label: 'This year' },
  { value: 'all' as const, label: 'All time' },
]

function items(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`
}

/**
 * What the cool-off did: the four figures the wishlist leads with, over the
 * calendar year so far or all time. Every figure is served
 * (`guide.wishlist.wishlist_figures`); this only words them. The chart, the
 * reasons list and "by whose" follow with the report's redesign.
 */
export function WishlistReport({ budgetId }: Props) {
  const { formatMoney } = useFormatters()
  const [range, setRange] = useState<WishlistRange>('year')
  const { data, isLoading, isError, error, refetch } = useWishlistReport(budgetId, range)
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading...</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />
  if (!data) return null

  const f = data.figures
  const empty = f.bought_count === 0 && f.let_go_count === 0

  return (
    <div className="report-section surface">
      <ReportHeader>
        <h2 className="report-section__title">Wishlist</h2>
        <ReportInfoButton title="Wishlist">
          <p>
            What the cool-off did. <strong>Waited it out</strong> is how many of the items you
            bought were bought only after their cool-off was over. <strong>Not spent</strong> is
            what the items you let go of would have cost.
          </p>
          <p>
            An item counts in the window its ending falls in: this year (January 1 to today), or all
            time.
          </p>
        </ReportInfoButton>
        <SegmentedControl
          label="Window"
          size="sm"
          value={range}
          onValueChange={setRange}
          options={RANGES}
        />
        <div className="ms-auto">
          <ReportExportButton
            reportId="wishlist"
            getRows={() => [
              { metric: 'bought_after_cooling', value: f.bought_after_cooling },
              { metric: 'bought_count', value: f.bought_count },
              { metric: 'average_days', value: f.average_days },
              { metric: 'not_spent_total', value: f.not_spent_total },
              { metric: 'let_go_count', value: f.let_go_count },
              { metric: 'let_go_during_cooling', value: f.let_go_during_cooling },
            ]}
            captureRef={captureRef}
          />
        </div>
      </ReportHeader>

      {empty ? (
        <div className="reports-empty">
          <p>Nothing bought or let go {range === 'year' ? 'this year' : 'yet'}.</p>
        </div>
      ) : (
        <div ref={captureRef} className="report-capture">
          <MetricRow>
            <MetricCard
              label="Waited it out"
              value={`${f.bought_after_cooling} of ${f.bought_count}`}
              sub="bought after the cool-off"
            />
            <MetricCard
              label="Not spent"
              value={formatMoney(f.not_spent_total)}
              sub={`${items(f.let_go_count)} let go`}
            />
            <MetricCard
              label="Let go while cooling"
              value={String(f.let_go_during_cooling)}
              sub={`of ${items(f.let_go_count)} let go`}
            />
            <MetricCard
              // A mean, so "Average" — "Typical" is a median everywhere else.
              label="Average days to buy"
              // None, not zero: an average of no purchases is not "same day".
              value={f.average_days === null ? '—' : `${f.average_days}d`}
              sub={
                f.shortest && f.longest
                  ? `${f.shortest.days}d (${f.shortest.name}) to ${f.longest.days}d (${f.longest.name})`
                  : 'nothing bought'
              }
            />
          </MetricRow>
        </div>
      )}
    </div>
  )
}
