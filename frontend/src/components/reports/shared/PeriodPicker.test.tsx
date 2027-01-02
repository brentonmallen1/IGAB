/** The one period picker: what it offers, what it sets, and what it says on a
 *  report that cannot draw the chosen period. */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const range = vi.hoisted(() => ({
  current: undefined as { earliest_month: string | null; months_available: number } | undefined,
}))
const mobile = vi.hoisted(() => ({ current: false }))
vi.mock('../../../api/reports', () => ({ useReportRange: () => ({ data: range.current }) }))
vi.mock('../../../hooks/useMediaQuery', () => ({
  useIsMobile: () => mobile.current,
  useIsTouch: () => mobile.current,
}))

import { defaultFilters, useReportStore, type ReportTab } from '../../../stores/reportStore'
import { pinTimeZone } from '../../../test-utils/timeZone'
import { PeriodPicker } from './PeriodPicker'

const filters = () => useReportStore.getState().filters

function open(tab: ReportTab = 'spending-trends') {
  useReportStore.setState({ activeTab: tab })
  render(<PeriodPicker />)
  const trigger = screen.getByRole('button', { name: /^Period:/ })
  fireEvent.click(trigger)
  const panel = within(screen.getByRole('dialog', { name: 'Period' }))
  return { trigger, panel, pick: (name: RegExp) => panel.getByRole('button', { name }) }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 17, 12))
  range.current = { earliest_month: '2024-03-01', months_available: 31 }
  mobile.current = false
  useReportStore.setState({ filters: defaultFilters() })
})
afterEach(() => vi.useRealTimers())

describe('PeriodPicker', () => {
  it('names the period, sets the picked one, and closes onto its button', () => {
    const { trigger, pick } = open()
    expect(trigger).toHaveAccessibleName('Period: Last Month')
    expect(pick(/^Last Month/)).toHaveAttribute('aria-current', 'true')

    fireEvent.click(pick(/^Last 6 Months/))

    expect(filters()).toMatchObject({
      startDate: '2026-03-01',
      endDate: '2026-08-31',
      datePreset: 'last-6',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAccessibleName('Period: Last 6 Months')
  })

  it('sends All Time as the budget’s own dates, never a sentinel', () => {
    fireEvent.click(open().pick(/^All Time/))
    expect(filters()).toMatchObject({ startDate: '2024-03-01', endDate: '2026-09-17' })
  })

  it('offers only windows the history fills', () => {
    // 31 months: a 36-month window draws empty months, which read as lost data.
    const { panel } = open()
    expect(panel.getByRole('button', { name: /^Last 24 Months/ })).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /^Last 36 Months/ })).toBeNull()
  })

  it('offers no All Time on a budget with no history, and every other window', () => {
    range.current = { earliest_month: null, months_available: 0 }
    const { panel } = open()
    expect(panel.queryByRole('button', { name: /^All Time/ })).toBeNull()
    expect(panel.getByRole('button', { name: /^Last 60 Months/ })).toBeInTheDocument()
  })

  it('takes any dates, and keeps the day a cleared field had', () => {
    const { panel, trigger } = open()
    fireEvent.change(panel.getByLabelText('From'), { target: { value: '2026-02-03' } })
    expect(filters()).toMatchObject({ startDate: '2026-02-03', datePreset: null })
    fireEvent.change(panel.getByLabelText('To'), { target: { value: '' } })
    expect(filters().endDate).toBe('2026-08-31')
    expect(trigger).toHaveAccessibleName('Period: Feb 3 – Aug 31')
  })

  it('moves All Time to the budget on screen', () => {
    // Its dates are stored, and they are the last budget's.
    useReportStore
      .getState()
      .setFilters({ startDate: '2019-01-01', endDate: '2026-09-17', datePreset: 'all-time' })
    open()
    expect(filters().startDate).toBe('2024-03-01')
  })

  it('draws nothing on a report with no period', () => {
    useReportStore.setState({ activeTab: 'wishlist' })
    expect(render(<PeriodPicker />).container).toBeEmptyDOMElement()
  })

  it('opens as a sheet on a phone', async () => {
    mobile.current = true
    const { pick } = open()
    fireEvent.click(pick(/^Last 3 Months/))
    expect(filters().datePreset).toBe('last-3')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})

describe('PeriodPicker on a report drawn by the month', () => {
  it('shows the fallback, says whose choice it leaves out, and keeps it', () => {
    const { trigger, pick } = open('savings-rate')
    expect(trigger).toHaveAccessibleName('Period: Last 12 Months')
    expect(screen.getByText('Last Month not used here')).toBeInTheDocument()
    expect(pick(/^Last Month/)).toBeDisabled()
    expect(pick(/^Last Month/)).toHaveTextContent('your choice elsewhere')
    expect(pick(/^Custom dates/)).toBeDisabled()
    expect(filters().datePreset).toBe('last-month')
  })

  it('draws the choice itself when it can, with no badge', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    const { trigger, pick } = open('savings-rate')
    fireEvent.click(pick(/^Year to Date/))
    expect(trigger).toHaveAccessibleName('Period: Year to Date')
    expect(screen.queryByText(/not used here/)).toBeNull()
  })

  it('says when Year to Date opens, before the year has three months', () => {
    vi.setSystemTime(new Date(2027, 0, 12, 12))
    const { pick } = open('savings-rate')
    expect(pick(/^Year to Date/)).toBeDisabled()
    expect(pick(/^Year to Date/)).toHaveTextContent('from April 2027')
  })

  it('calls typed dates custom', () => {
    useReportStore
      .getState()
      .setFilters({ startDate: '2026-02-03', endDate: '2026-02-09', datePreset: null })
    open('savings-rate')
    expect(screen.getByText('Custom dates not used here')).toBeInTheDocument()
  })
})

/** The presets were once UTC dates: at 00:30 on 1 September in Berlin, "This
 *  Month" asked for 31 August onwards. */
describe('PeriodPicker ahead of Greenwich', () => {
  pinTimeZone('Europe/Berlin')

  it.each([
    [/^This Month so far/, '2026-09-01', '2026-09-01'],
    [/^Last Month/, '2026-08-01', '2026-08-31'],
    [/^Last 3 Months/, '2026-06-01', '2026-08-31'],
    [/^Year to Date/, '2026-01-01', '2026-09-01'],
  ])('%s is in local days', (name, startDate, endDate) => {
    vi.setSystemTime(new Date(2026, 8, 1, 0, 30))
    fireEvent.click(open().pick(name))
    expect(filters()).toMatchObject({ startDate, endDate })
  })
})
