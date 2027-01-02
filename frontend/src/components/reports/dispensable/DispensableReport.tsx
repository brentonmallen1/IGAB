import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useDispensableReport } from '../../../api/reports'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { sectionHref } from '../../../pages/SettingsPage/settingsSections'
import { useReportStore } from '../../../stores/reportStore'
import { today } from '../../../utils/dates'
import { systemTagName } from '../../settings/TagsPanel/systemTagHelp'
import { Button, Tabs } from '../../ui'
import { MetricCard } from '../MetricCard'
import { MetricRow } from '../MetricRow'
import { ReportErrorState } from '../ReportErrorState'
import { ReportExportButton } from '../ReportExportButton/ReportExportButton'
import { ReportHeader } from '../ReportHeader'
import { ReportInfoButton, ReportScopeNote } from '../ReportInfoButton'
import { periodHeading } from '../overviewMetrics'
import { CategoriesTab } from './CategoriesTab'
import { OverviewTab } from './OverviewTab'
import { PayeesTab } from './PayeesTab'
import { PurchasesTab } from './PurchasesTab'
import { dispensableMetrics, exportRows, type DispensableTab } from './dispensableView'

interface Props {
  budgetId: string
}

const TAGS_HREF = sectionHref({ id: 'tags', page: 'settings' })

const TABS: { value: DispensableTab; label: string }[] = [
  { value: 'overview', label: 'Overview' },
  { value: 'purchases', label: 'Purchases' },
  { value: 'payees', label: 'Payees' },
  { value: 'categories', label: 'Categories' },
]

/**
 * Where the money that could have stayed went, and whether it stayed within
 * what was set aside for it. Four figures over four tabs: by month, by
 * purchase, by payee and by category, each adding up to the same Spent. The
 * server decides every figure (`services/dispensable.py`).
 */
export function DispensableReport({ budgetId }: Props) {
  const { formatMoney, formatMonthShort, formatDayMonth, formatDate } = useFormatters()
  const isMobile = useIsMobile()
  const filters = useReportStore((s) => s.filters)
  const [tab, setTab] = useState<DispensableTab>('overview')
  const { data, isLoading, isError, error, refetch } = useDispensableReport(
    budgetId,
    filters.startDate,
    filters.endDate
  )
  const captureRef = useRef<HTMLDivElement>(null)

  if (isLoading) return <div className="report-loading">Loading…</div>
  if (isError) return <ReportErrorState error={error} onRetry={() => refetch()} />
  if (!data) return null

  const tag = systemTagName('dispensable')
  const now = today()
  const heading = (start: string, end: string) =>
    periodHeading(start, end, now, formatMonthShort, formatDayMonth, formatDate)

  return (
    <div className="report-section surface">
      <ReportHeader>
        <h2 className="report-section__title">Dispensable</h2>
        <ReportInfoButton title="Dispensable">
          <p>
            What went to categories tagged <strong>{tag}</strong> — the things you could do without
            — net of refunds. It reads whole months, because an assignment is a month’s.
          </p>
          <p>
            <strong>Available</strong> is what those categories hold at the end of each month, as
            the budget page shows it. It grows while you save for a larger purchase and drops when
            you buy it. <strong>Over by</strong> counts only what the money in the category, earlier
            months’ included, did not cover.
          </p>
          <p>
            A <strong>purchase</strong> is one transaction: a split’s tagged lines together are one
            purchase, of what they came to. <strong>Vs before</strong> is the same number of days
            just before the range.
          </p>
          <ReportScopeNote report="dispensable" />
        </ReportInfoButton>
        <div className="ms-auto">
          <ReportExportButton
            reportId={`dispensable-${tab}`}
            getRows={() => exportRows(data, tab)}
            captureRef={captureRef}
            window={{ start: data.start_date, end: data.end_date }}
          />
        </div>
      </ReportHeader>

      {data.tagged_category_count === 0 ? (
        <div className="reports-empty flex flex-col gap-sm">
          <p className="m-0">
            Nothing is tagged <strong>{tag}</strong> yet. Tag the categories you could do without —
            coffee, takeout, small buys — and this report adds them up.
          </p>
          <p className="m-0">
            <Button variant="link" asChild>
              <Link to={TAGS_HREF}>Choose {tag} categories in Settings → Tags</Link>
            </Button>
          </p>
        </div>
      ) : (
        <div ref={captureRef} className="report-capture flex flex-col gap-lg">
          <p className="m-0 text-sm text-fg-secondary">
            {heading(data.start_date, data.end_date)}
            {data.previous_start && data.previous_end
              ? ` · before: ${heading(data.previous_start, data.previous_end)}`
              : ''}
          </p>
          <MetricRow>
            {dispensableMetrics(data, formatMoney, formatMonthShort).map((m) => (
              <MetricCard
                key={m.label}
                label={m.label}
                value={m.value}
                sub={m.sub}
                delta={m.delta ?? undefined}
                warning={m.warning}
              />
            ))}
          </MetricRow>
          <div className="flex flex-col gap-md">
            <Tabs
              label="Dispensable views"
              value={tab}
              onValueChange={setTab}
              options={TABS}
              fill={isMobile}
            />
            <div role="tabpanel" aria-label={TABS.find((t) => t.value === tab)?.label}>
              {tab === 'overview' && <OverviewTab data={data} tag={tag} />}
              {tab === 'purchases' && <PurchasesTab data={data} />}
              {tab === 'payees' && <PayeesTab data={data} tag={tag} />}
              {tab === 'categories' && <CategoriesTab data={data} tag={tag} />}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
