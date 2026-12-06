import type { Meta, StoryObj } from '@storybook/react-vite'
import { Funnel, Layers } from 'lucide-react'
import { useState } from 'react'
import { ActionChip, ChipRemove, DateChip, SelectChip, ToggleChip } from './Chip'
import type { Tone } from './tones'

const meta: Meta = { title: 'Primitives/Chip' }
export default meta
type Story = StoryObj

const STATUSES: { label: string; count: number; tone: Tone }[] = [
  { label: 'Overspent', count: 8, tone: 'negative' },
  { label: 'Underfunded', count: 1, tone: 'warning' },
  { label: 'Pending', count: 0, tone: 'neutral' },
  { label: 'Money available', count: 35, tone: 'positive' },
]

const GROUPS = [
  { label: 'Statuses', options: [{ value: 'pending', label: 'Pending' }] },
  { label: 'Saved', options: [{ value: 'f1', label: 'Essentials only' }] },
]

/** The budget's filter bar: statuses on or off, then the rest behind a select. */
export const FilterBar: Story = {
  render: function Render() {
    const [on, setOn] = useState<string | null>('Overspent')
    const [more, setMore] = useState('')
    return (
      <div className="flex flex-wrap items-center gap-xs bg-chrome p-sm">
        {STATUSES.map((s) => (
          <ToggleChip
            key={s.label}
            tone={s.tone}
            pressed={on === s.label}
            disabled={s.count === 0}
            onClick={() => setOn(on === s.label ? null : s.label)}
          >
            {s.label} <span className="tabular-nums">{s.count}</span>
          </ToggleChip>
        ))}
        <SelectChip
          value={more}
          onChange={setMore}
          groups={GROUPS}
          placeholder="More filters"
          emptyLabel="No filter"
          icon={Funnel}
          active={more !== ''}
          title="Other statuses and your saved filters"
          ariaLabel="More filters"
        />
      </div>
    )
  },
}

/** Figures that open what they count: the budget header's overspent pair.
 *  Overspent now is a state, so it sits on red; last month is settled. */
export const ActionChips: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-sm bg-chrome p-sm">
      <ActionChip tone="negative" title="Cover overspending">
        -$120.00 <span>overspent</span>
      </ActionChip>
      <ActionChip title="-$50.00 overspent last month">
        -$50.00 <span>overspent last month</span>
      </ActionChip>
      <ActionChip tone="warning" aria-label="2 things need a look">
        2
      </ActionChip>
      <ActionChip tone="info" aria-label="1 thing needs a look">
        1
      </ActionChip>
    </div>
  ),
}

/** The quick-add date row: the common days, then any other. */
export const DateChips: Story = {
  render: function Render() {
    const [date, setDate] = useState('2026-09-29')
    const today = '2026-09-29'
    const yesterday = '2026-09-28'
    return (
      <div className="flex gap-xs">
        <ToggleChip pressed={date === today} onClick={() => setDate(today)}>
          Today
        </ToggleChip>
        <ToggleChip pressed={date === yesterday} onClick={() => setDate(yesterday)}>
          Yesterday
        </ToggleChip>
        <DateChip
          value={date}
          onChange={setDate}
          pressed={date !== today && date !== yesterday}
          aria-label="Date"
        >
          {date !== today && date !== yesterday ? date.slice(5) : 'Other'}
        </DateChip>
      </div>
    )
  },
}

/** The ✕ that takes a chip away, in the chip's own colour. */
export const RemovableChips: Story = {
  render: () => (
    <div className="flex gap-xs">
      {['text-accent', 'text-positive', 'text-negative'].map((tone) => (
        <span
          key={tone}
          className={`inline-flex items-center gap-2xs rounded-full border border-edge-strong px-sm text-sm ${tone}`}
        >
          Groceries
          <ChipRemove label="Remove Groceries" />
        </span>
      ))}
    </div>
  ),
}

/** In a sheet: full width, the label taking what is left. */
export const Fill: Story = {
  render: function Render() {
    const [view, setView] = useState('')
    return (
      <div className="max-w-[360px]">
        <SelectChip
          fill
          value={view}
          onChange={setView}
          groups={[{ label: '', options: [{ value: 'v1', label: 'By due date' }] }]}
          placeholder="Default groups"
          icon={Layers}
          active={view !== ''}
          title="How categories are grouped"
          ariaLabel="View"
        />
      </div>
    )
  },
}
