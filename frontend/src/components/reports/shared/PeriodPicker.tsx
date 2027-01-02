import { Calendar, Check, ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useReportRange } from '../../../api/reports'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useAppStore } from '../../../stores/appStore'
import { TAB_FILTER_SUPPORT, useReportStore } from '../../../stores/reportStore'
import {
  DATE_PRESETS,
  MIN_REPORT_MONTHS,
  MONTHS_FALLBACK,
  presetFor,
  wholeMonths,
  type DatePreset,
  type DatePresetId,
  type DateSpan,
} from '../../../utils/datePresets'
import { yearToDate } from '../../../utils/dateWindow'
import { addMonths } from '../../../utils/dates'
import { AnchoredPanel } from '../../common/AnchoredPanel/AnchoredPanel'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { Badge, Button, Input } from '../../ui'
import { cn } from '../../ui/cn'
import { usePeriodHeading } from './usePeriodHeading'

const CUSTOM_LABEL = 'Custom dates'
const ROW = 'w-full justify-start gap-sm px-sm'

/**
 * The period every report shares: one button in one place, one remembered
 * choice. There were two, a row of date presets on nine reports and a months
 * select on sixteen, and neither knew what the other was set to.
 *
 * A report drawn by the month cannot show every period. It shows the fallback
 * and says whose choice it is leaving out; the choice itself is not touched.
 */
export function PeriodPicker() {
  const [open, setOpen] = useState(false)
  const isMobile = useIsMobile()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: range } = useReportRange(budgetId)
  const heading = usePeriodHeading()
  const { formatMonth, formatMonthShort } = useFormatters()
  const { activeTab, filters, setFilters } = useReportStore()
  const { startDate, endDate, datePreset } = filters
  const earliest = range?.earliest_month ?? null
  const byMonth = TAB_FILTER_SUPPORT[activeTab].period === 'months'

  // All Time is stored as dates, and they are the budget's: another budget, or
  // older history imported since, begins on another day.
  useEffect(() => {
    if (datePreset === 'all-time' && earliest && earliest !== startDate) {
      setFilters({ startDate: earliest })
    }
  }, [datePreset, earliest, startDate, setFilters])

  if (TAB_FILTER_SUPPORT[activeTab].period === null) return null

  const chosen = presetFor(datePreset, { start: startDate, end: endDate })
  const drawable = (id: DatePresetId | null) => !byMonth || wholeMonths(id, startDate) !== null
  const shown = drawable(chosen) ? chosen : MONTHS_FALLBACK.id
  const labelOf = (id: DatePresetId | null) => DATE_PRESETS.find((p) => p.id === id)?.label

  // A window longer than the history draws empty months, which read as lost
  // data. The one on screen is listed whatever its length.
  const available = range?.months_available || Infinity
  const offered = DATE_PRESETS.filter(
    (p) => p.id === shown || (p.id === 'all-time' ? earliest !== null : (p.months ?? 0) < available)
  )
  const countsMonths = (p: DatePreset) => p.months !== undefined || p.id === 'all-time'

  function datesOf({ id, months }: DatePreset, { start, end }: DateSpan): string {
    if (id === 'all-time') return `since ${formatMonthShort(start)}`
    if (months) return `${formatMonthShort(start)} – ${formatMonthShort(end)}`
    return heading(start, end)
  }

  function whyNot(id: DatePresetId): string {
    if (id === chosen) return 'your choice elsewhere'
    if (id !== 'year-to-date') return ''
    return `from ${formatMonth(addMonths(yearToDate().start, MIN_REPORT_MONTHS))}`
  }

  const option = (preset: DatePreset) => {
    const span = preset.span({ earliest: earliest ?? startDate })
    const on = preset.id === shown
    const off = !drawable(preset.id)
    return (
      <Button
        key={preset.id}
        variant="ghost"
        className={cn(ROW, on && 'bg-hover')}
        aria-current={on || undefined}
        disabled={off}
        onClick={() => {
          setFilters({ startDate: span.start, endDate: span.end, datePreset: preset.id })
          setOpen(false)
          triggerRef.current?.focus()
        }}
      >
        <Check aria-hidden className={on ? undefined : 'invisible'} />
        {preset.label}
        <span className="ms-auto text-xs font-normal text-fg-muted">
          {off ? whyNot(preset.id) : datesOf(preset, span)}
        </span>
      </Button>
    )
  }

  const list = (
    <div className="flex flex-col p-xs">
      <Heading>Complete months</Heading>
      {offered.filter(countsMonths).map(option)}
      <Heading>{byMonth ? `Needs ${MIN_REPORT_MONTHS} complete months` : 'Other periods'}</Heading>
      {offered.filter((p) => !countsMonths(p)).map(option)}
      {byMonth ? (
        <Button variant="ghost" className={ROW} disabled>
          <Check aria-hidden className="invisible" />
          {CUSTOM_LABEL}
          <span className="ms-auto text-xs font-normal text-fg-muted">
            {chosen === null && 'your choice elsewhere'}
          </span>
        </Button>
      ) : (
        <>
          <Heading>{CUSTOM_LABEL}</Heading>
          <div className="flex gap-sm px-sm pb-sm">
            <DateField
              label="From"
              value={startDate}
              max={endDate}
              onPick={(day) => setFilters({ startDate: day, datePreset: null })}
            />
            <DateField
              label="To"
              value={endDate}
              min={startDate}
              onPick={(day) => setFilters({ endDate: day, datePreset: null })}
            />
          </div>
        </>
      )}
    </div>
  )

  return (
    <div className="flex min-w-0 items-center gap-sm phone:flex-1 phone:flex-wrap">
      <Button
        ref={triggerRef}
        size="sm"
        className="justify-start phone:flex-1"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Period: ${labelOf(shown) ?? heading(startDate, endDate)}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Calendar aria-hidden />
        <span className="grid text-left">
          {/* The longest name holds the width, so picking another does not
              move the filters beside it. */}
          <span aria-hidden className="invisible col-start-1 row-start-1">
            This Month so far
          </span>
          <span className="col-start-1 row-start-1">
            {labelOf(shown) ?? heading(startDate, endDate)}
          </span>
        </span>
        <ChevronDown aria-hidden className="ms-auto" />
      </Button>
      {shown !== chosen && <Badge>{labelOf(chosen) ?? CUSTOM_LABEL} not used here</Badge>}
      {isMobile ? (
        <BottomSheet
          open={open}
          onClose={() => setOpen(false)}
          title="Period"
          historyKey="report-period"
        >
          {list}
        </BottomSheet>
      ) : (
        <AnchoredPanel
          anchorRef={triggerRef}
          open={open}
          onClose={() => setOpen(false)}
          label="Period"
          width={340}
        >
          {list}
        </AnchoredPanel>
      )}
    </div>
  )
}

function Heading({ children }: { children: string }) {
  return <p className="m-0 px-sm pt-sm pb-2xs text-xs font-semibold text-fg-muted">{children}</p>
}

/** A cleared field keeps the day it had: a period needs both ends. */
function DateField({
  label,
  onPick,
  ...props
}: {
  label: string
  value: string
  min?: string
  max?: string
  onPick: (day: string) => void
}) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-2xs text-xs text-fg-secondary">
      {label}
      <Input
        type="date"
        size="sm"
        {...props}
        onChange={(e) => e.target.value && onPick(e.target.value)}
      />
    </label>
  )
}
