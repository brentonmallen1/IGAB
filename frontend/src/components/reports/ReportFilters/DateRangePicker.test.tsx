/**
 * The date-range toolbar the ten explicit-range reports share.
 *
 * It offered seven fixed presets and no way to say "everything". The
 * months-based picker beside it had learned that windows should follow the
 * budget's own history; this had not, so the same question got two different
 * answers depending on which report you were looking at.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

const range = vi.hoisted(() => ({
  current: null as { earliest_month: string | null; months_available: number } | null,
}))
vi.mock('../../../api/reports', () => ({ useReportRange: () => ({ data: range.current }) }))
vi.mock('../../../stores/appStore', () => ({ useAppStore: () => 'b1' }))

import { DateRangePicker } from './DateRangePicker'
import { toISODate } from '../../../utils/dates'
import { pinTimeZone } from '../../../test-utils/timeZone'

// The component's own formatter, deliberately. `new Date().toISOString()` is
// the UTC date, so this file failed every evening west of UTC — the same
// round-trip the picker itself stopped doing, left behind in its test.
const TODAY = toISODate(new Date())

function mount(onChange = vi.fn()) {
  render(
    <DateRangePicker
      startDate="2026-01-01"
      endDate="2026-01-31"
      preset={null}
      onChange={onChange}
    />
  )
  return onChange
}

describe('DateRangePicker — All Time', () => {
  it('offers it once the budget has history', () => {
    range.current = { earliest_month: '2024-03-01', months_available: 30 }
    mount()
    expect(screen.getByRole('radio', { name: 'All Time' })).toBeInTheDocument()
  })

  it('resolves to real dates rather than sending a sentinel', async () => {
    // Same discipline as the months picker: the server sees an ordinary
    // range, so no endpoint needs to learn what "all" means.
    range.current = { earliest_month: '2024-03-01', months_available: 30 }
    const onChange = mount()

    await userEvent.click(screen.getByRole('radio', { name: 'All Time' }))

    expect(onChange).toHaveBeenCalledWith({ start: '2024-03-01', end: TODAY }, 'all-time')
  })

  it('is hidden on a budget with no history, where it would be an empty range', () => {
    range.current = { earliest_month: null, months_available: 0 }
    mount()
    expect(screen.queryByRole('radio', { name: 'All Time' })).toBeNull()
    // The fixed presets are unaffected.
    expect(screen.getByRole('radio', { name: 'Last Month' })).toBeInTheDocument()
  })

  it('is hidden while the span is still loading', () => {
    range.current = null
    mount()
    expect(screen.queryByRole('radio', { name: 'All Time' })).toBeNull()
  })

  it('reads as the active preset when the dates match it', async () => {
    range.current = { earliest_month: '2024-03-01', months_available: 30 }
    const onChange = vi.fn()
    render(
      <DateRangePicker startDate="2024-03-01" endDate={TODAY} preset={null} onChange={onChange} />
    )

    expect(screen.getByRole('radio', { name: 'All Time' })).toBeChecked()
  })
})

/**
 * The presets once built their dates as `toISOString().slice(0, 10)` of a
 * local Date — UTC, so at 00:30 on 1 September in Berlin "This Month" asked
 * for 31 August onwards, and "Last Month" for 31 July to 30 August. Pinned
 * to that moment, the only kind that shows it: in UTC the two agree.
 */
describe('DateRangePicker presets ahead of Greenwich', () => {
  pinTimeZone('Europe/Berlin')
  afterEach(() => {
    vi.useRealTimers()
  })

  function clickAt(label: string) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 1, 0, 30))
    range.current = null
    const onChange = mount()
    fireEvent.click(screen.getByRole('radio', { name: label }))
    return onChange
  }

  it('This Month so far starts on the local 1st and ends today', () => {
    expect(clickAt('This Month so far')).toHaveBeenCalledWith(
      { start: '2026-09-01', end: '2026-09-01' },
      'this-month'
    )
  })

  it('Last Month is the whole previous local month', () => {
    expect(clickAt('Last Month')).toHaveBeenCalledWith(
      { start: '2026-08-01', end: '2026-08-31' },
      'last-month'
    )
  })

  it('Last 3 Months is the three complete months before this one', () => {
    // It was the running month and the two before, through today: every
    // figure over it mixed in a partial month (D5).
    expect(clickAt('Last 3 Months')).toHaveBeenCalledWith(
      { start: '2026-06-01', end: '2026-08-31' },
      'last-3'
    )
  })

  it('Year to Date starts on the local New Year', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 0, 1, 0, 30))
    range.current = null
    const onChange = mount()
    fireEvent.click(screen.getByRole('radio', { name: 'Year to Date' }))
    expect(onChange).toHaveBeenCalledWith(
      { start: '2026-01-01', end: '2026-01-01' },
      'year-to-date'
    )
  })
})

/**
 * Dates alone cannot say which button was pressed. On January 1 "Year to
 * Date" and "This Month so far" are the same day, so pressing the first lit
 * the second.
 */
describe('DateRangePicker on January 1', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('lights the button that was pressed', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2027, 0, 1, 12))
    range.current = null
    render(
      <DateRangePicker
        startDate="2027-01-01"
        endDate="2027-01-01"
        preset="year-to-date"
        onChange={vi.fn()}
      />
    )
    expect(screen.getByRole('radio', { name: 'Year to Date' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'This Month so far' })).not.toBeChecked()
  })

  it('offers no Last Year', () => {
    mount()
    expect(screen.queryByRole('radio', { name: 'Last Year' })).toBeNull()
  })
})
