import { useState } from 'react'
import { Calendar } from 'lucide-react'
import { useAppStore } from '../../../stores/appStore'
import { useReportRange } from '../../../api/reports'
import { Input, SegmentedControl } from '../../ui'
import './DateRangePicker.css'
import { today } from '../../../utils/dates'
import { lastMonthsWindow, lastMonthWindow, thisMonthWindow } from '../../../utils/dateWindow'

interface Props {
  startDate: string
  endDate: string
  onChange: (start: string, end: string) => void
}

interface Preset {
  label: string
  getValue: () => { start: string; end: string }
}

/** "Last N Months" is the last N complete months (`lastMonthsWindow`). */
function lastMonths(n: number): Preset {
  return { label: `Last ${n} Months`, getValue: () => lastMonthsWindow(n) }
}

// Every preset is a dateWindow helper. The picker once kept its own
// firstOfMonth / lastOfMonth / subtractMonths beside the module that already
// does that arithmetic, and "This Month" was written twice — here and in the
// report store's default — where a drift leaves the default matching no preset.
// "This Month so far" says it on the button: a month in progress is half a
// month, and every figure over it is month-to-date.
const PRESETS: Preset[] = [
  { label: 'Last Month', getValue: lastMonthWindow },
  { label: 'This Month so far', getValue: thisMonthWindow },
  lastMonths(3),
  lastMonths(6),
  lastMonths(12),
  {
    label: 'This Year',
    getValue: () => {
      const t = today()
      return { start: `${t.slice(0, 4)}-01-01`, end: t }
    },
  },
  {
    label: 'Last Year',
    getValue: () => {
      const y = Number(today().slice(0, 4)) - 1
      return { start: `${y}-01-01`, end: `${y}-12-31` }
    },
  },
]

/** "All time" needs the budget's own history, so it cannot be a static preset
 *  like the others. Resolved to a real date here, exactly as the months-based
 *  picker resolves its own "All time" to a real month count — no sentinel
 *  travels to the server either way. */
function allTimePreset(earliestMonth: string): Preset {
  return {
    label: 'All Time',
    getValue: () => ({ start: earliestMonth, end: today() }),
  }
}

/** The Custom segment's value: never a preset's label. */
const CUSTOM = '__custom__'

export function DateRangePicker({ startDate, endDate, onChange }: Props) {
  const [showCustom, setShowCustom] = useState(false)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: range } = useReportRange(budgetId)
  // Absent on an empty budget, where "all time" would be an empty range.
  const presets = range?.earliest_month
    ? [...PRESETS, allTimePreset(range.earliest_month)]
    : PRESETS

  function applyPreset(preset: Preset) {
    const { start, end } = preset.getValue()
    onChange(start, end)
    setShowCustom(false)
  }

  function activePreset() {
    for (const p of presets) {
      const { start, end } = p.getValue()
      if (start === startDate && end === endDate) return p.label
    }
    return null
  }

  const active = activePreset()

  return (
    <div className="drp">
      <SegmentedControl
        label="Date range"
        size="sm"
        className="drp__presets"
        value={showCustom || !active ? CUSTOM : active}
        onValueChange={(v) => {
          if (v === CUSTOM) setShowCustom(true)
          else applyPreset(presets.find((p) => p.label === v)!)
        }}
        options={[
          ...presets.map((p) => ({ value: p.label, label: p.label })),
          {
            value: CUSTOM,
            label: (
              <>
                <Calendar aria-hidden />
                Custom
              </>
            ),
          },
        ]}
      />
      {(showCustom || (!active && (startDate || endDate))) && (
        <div className="drp__custom">
          <label className="drp__label">
            From
            <Input
              type="date"
              size="sm"
              value={startDate}
              onChange={(e) => onChange(e.target.value, endDate)}
            />
          </label>
          <span className="drp__sep">–</span>
          <label className="drp__label">
            To
            <Input
              type="date"
              size="sm"
              value={endDate}
              onChange={(e) => onChange(startDate, e.target.value)}
            />
          </label>
        </div>
      )}
    </div>
  )
}
