import { useState } from 'react'
import { Calendar } from 'lucide-react'
import { useAppStore } from '../../../stores/appStore'
import { useReportRange } from '../../../api/reports'
import { Input, SegmentedControl } from '../../ui'
import './DateRangePicker.css'
import {
  DATE_PRESETS,
  presetFor,
  type DatePresetId,
  type DateSpan,
} from '../../../utils/datePresets'

interface Props {
  startDate: string
  endDate: string
  /** The preset last chosen, which two presets with the same dates need. */
  preset: DatePresetId | null
  /** `preset` is null for dates typed into the custom fields. */
  onChange: (range: DateSpan, preset: DatePresetId | null) => void
}

/** The Custom segment's value: never a preset's id. */
const CUSTOM = '__custom__'

export function DateRangePicker({ startDate, endDate, preset, onChange }: Props) {
  const [showCustom, setShowCustom] = useState(false)
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const { data: range } = useReportRange(budgetId)
  // All Time needs the budget's own history. Absent on an empty budget, where
  // it would be an empty range. Resolved to real dates here, exactly as the
  // months-based picker resolves its own: no sentinel travels to the server.
  const earliest = range?.earliest_month
  const presets = earliest ? DATE_PRESETS : DATE_PRESETS.filter((p) => p.id !== 'all-time')
  const ctx = { earliest: earliest ?? startDate }
  const active = presetFor(presets, preset, { start: startDate, end: endDate }, ctx)

  return (
    <div className="drp">
      <SegmentedControl
        label="Date range"
        size="sm"
        className="drp__presets"
        value={showCustom || !active ? CUSTOM : active}
        onValueChange={(v) => {
          if (v === CUSTOM) setShowCustom(true)
          else {
            const chosen = presets.find((p) => p.id === v)!
            onChange(chosen.span(ctx), chosen.id)
            setShowCustom(false)
          }
        }}
        options={[
          ...presets.map((p) => ({ value: p.id as string, label: p.label })),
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
              onChange={(e) => onChange({ start: e.target.value, end: endDate }, null)}
            />
          </label>
          <span className="drp__sep">–</span>
          <label className="drp__label">
            To
            <Input
              type="date"
              size="sm"
              value={endDate}
              onChange={(e) => onChange({ start: startDate, end: e.target.value }, null)}
            />
          </label>
        </div>
      )}
    </div>
  )
}
