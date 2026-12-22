/**
 * The Dispensable page: changes are coloured by direction, never worded as a
 * verdict; a category opens the rows it counted; an untagged budget is told
 * where the tag lives.
 */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../stores/appStore'
import { useReportStore } from '../../../stores/reportStore'
import { PRIVACY_MASK } from '../../../utils/money'
import { dispensableReport } from './dispensableReportFixture'

const state = vi.hoisted(() => ({ data: undefined as unknown, args: [] as unknown[] }))
vi.mock('../../../api/reports', () => ({
  useDispensableReport: (...args: unknown[]) => {
    state.args = args
    return { data: state.data, isLoading: false, isError: false, error: null, refetch: () => {} }
  },
}))
vi.mock('../ReportExportButton/ReportExportButton', () => ({ ReportExportButton: () => null }))

import { DispensableReport } from './DispensableReport'

function renderPage() {
  return render(
    <MemoryRouter>
      <DispensableReport budgetId="b1" />
    </MemoryRouter>
  )
}

/** The change line on the metric card named `label`. */
function cardDelta(label: string): HTMLElement {
  const card = screen
    .getByText(label, { selector: '.metric-card__label' })
    .closest('.metric-card') as HTMLElement
  return card.querySelector('.metric-card__delta') as HTMLElement
}

beforeEach(() => {
  state.data = dispensableReport()
  useAppStore.setState({ privacyMode: false })
  useReportStore.setState({ drillDown: null })
  useReportStore.getState().setFilters({ startDate: '2026-05-01', endDate: '2026-05-31' })
})

describe('DispensableReport', () => {
  it('reads the shared range', () => {
    renderPage()
    expect(state.args).toEqual(['b1', '2026-05-01', '2026-05-31'])
  })

  it('draws a drop in green and a rise in red, with no sentence about either', () => {
    renderPage()
    expect(cardDelta('Spent')).toHaveTextContent('-20.0% vs before')
    expect(cardDelta('Spent')).toHaveClass('metric-card__delta--good')
    expect(cardDelta('Under $20.00')).toHaveTextContent('+20.0% vs before')
    expect(cardDelta('Under $20.00')).toHaveClass('metric-card__delta--bad')
    expect(document.body.textContent).not.toMatch(/great|well done|nice|keep it up|good job/i)
  })

  it('masks the figures in privacy mode, but not the fixed small-purchase limit', () => {
    // The limit is a rule the app sets, not the budget's data: "Under $••••"
    // hid nothing and named no card.
    useAppStore.setState({ privacyMode: true })
    renderPage()
    const label = screen.getByText('Under $20.00', { selector: '.metric-card__label' })
    const card = label.closest('.metric-card') as HTMLElement
    expect(card).toHaveTextContent(`$${PRIVACY_MASK} in small purchases`)
    expect(document.body.textContent).not.toContain('$240.00')
  })

  it('colours each category’s change by its direction', () => {
    renderPage()
    const table = screen.getByRole('table', { name: 'By category' })
    expect(within(table).getByText('+$40.00')).toHaveClass('text-negative')
    expect(within(table).getByText('−$100.00')).toHaveClass('text-positive')
  })

  it('opens a category on the rows the report counted', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Coffee' }))
    expect(useReportStore.getState().drillDown).toEqual({
      kind: 'category',
      label: 'Coffee · Dispensable',
      scope: 'leaf',
      categoryIds: ['c-coffee'],
      dispensable: true,
      startDate: '2026-05-01',
      endDate: '2026-05-31',
    })
  })

  it('lists the payees bought from more than once', () => {
    renderPage()
    const table = screen.getByRole('table', { name: 'Bought from again' })
    expect(within(table).getByText('Corner Cafe')).toBeInTheDocument()
    expect(within(table).getByText('9')).toBeInTheDocument()
  })

  it('says when there is no window before, and draws no change', () => {
    state.data = dispensableReport({ previous: null, previous_start: null, previous_end: null })
    renderPage()
    expect(screen.getByText(/the window before predates the budget/)).toBeInTheDocument()
    expect(document.querySelector('.metric-card__delta')).toBeNull()
  })

  it('points an untagged budget at the tag instead of drawing zeros', () => {
    state.data = dispensableReport({ tagged_category_count: 0 })
    renderPage()
    expect(screen.getByText(/Nothing is tagged/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Choose Dispensable categories in Settings → Tags' })
    ).toHaveAttribute('href', expect.stringContaining('tags'))
    expect(document.querySelector('.metric-card')).toBeNull()
  })
})
