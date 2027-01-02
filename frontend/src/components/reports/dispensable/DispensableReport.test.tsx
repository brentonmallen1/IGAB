/**
 * The Dispensable page: four figures over four tabs, each adding up to the
 * same Spent; every line opens the rows it counted; an untagged budget is
 * told where the tag lives.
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

function open(tab: string) {
  fireEvent.click(screen.getByRole('tab', { name: tab }))
}

/** A table's body, one string per row. */
function rowsOf(name: string): string[] {
  const [, ...rows] = within(screen.getByRole('table', { name })).getAllByRole('row')
  return rows.map((r) => r.textContent ?? '')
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

  it('totals the months to the figures at the top', () => {
    renderPage()
    expect(document.querySelector('.metric-card--warning')).toHaveTextContent('$30.00')
    const rows = rowsOf('Month by month')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('$200.00$60.00$30.00')
    expect(rows[1]).toContain('$40.00$90.00—')
    expect(rows[2]).toBe('Total$210.00$240.00$60.00$30.004')
  })

  it('reads a single month without a chart or a total that repeats it', () => {
    const data = dispensableReport()
    state.data = { ...data, monthly: [data.monthly[1]] }
    renderPage()
    expect(rowsOf('Month by month')).toHaveLength(1)
    expect(screen.queryByLabelText('Series in this chart')).toBeNull()
  })

  it('marks a month the budget page states no balance for', () => {
    const data = dispensableReport()
    data.monthly[0].estimated = true
    state.data = data
    renderPage()
    expect(screen.getAllByText('estimated')).toHaveLength(1)
  })

  it('opens a month on the rows it counted', () => {
    renderPage()
    fireEvent.click(within(screen.getByRole('table')).getAllByRole('button')[0])
    expect(useReportStore.getState().drillDown).toMatchObject({
      kind: 'month',
      scope: 'leaf',
      dispensable: true,
      startDate: '2026-05-01',
      endDate: '2026-05-31',
    })
  })

  it('lists purchases largest first, each opening its transaction', () => {
    renderPage()
    open('Purchases')
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual([
      'Paper Lantern Crafts',
      'Noodle House',
      'No payee',
      'Paper Lantern Crafts',
    ])
    expect(links[0]).toHaveAttribute('href', '/accounts/a-visa?highlight=t-loom')
    expect(screen.getByText('Running share')).toBeInTheDocument()
  })

  it('searches, filters and reorders the purchases', () => {
    renderPage()
    open('Purchases')
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'c-takeout' } })
    expect(rowsOf('Purchases')).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Find a purchase'), { target: { value: 'loom' } })
    expect(screen.getByText('No purchase matches.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Find a purchase'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Newest' }))
    expect(rowsOf('Purchases')[0]).toContain('Noodle House')
    // A share run up by date says nothing.
    expect(screen.queryByText('Running share')).toBeNull()
  })

  it('drops a chosen category the new period has nothing in', () => {
    const { rerender } = renderPage()
    open('Purchases')
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'c-takeout' } })
    const data = dispensableReport()
    const kept = data.purchases.filter((p) => !p.category_ids.includes('c-takeout'))
    state.data = {
      ...data,
      purchases: kept,
      categories: data.categories.filter((c) => c.category_id !== 'c-takeout'),
    }
    rerender(
      <MemoryRouter>
        <DispensableReport budgetId="b1" />
      </MemoryRouter>
    )
    expect(kept.length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Category')).toHaveValue('')
    expect(rowsOf('Purchases')).toHaveLength(kept.length)
  })

  it('opens a long list a stretch at a time', () => {
    const data = dispensableReport()
    const one = data.purchases[0]
    data.purchases = Array.from({ length: 30 }, (_, i) => ({ ...one, transaction_id: `t${i}` }))
    state.data = data
    renderPage()
    open('Purchases')
    expect(screen.getAllByRole('link')).toHaveLength(25)
    fireEvent.click(screen.getByRole('button', { name: 'Show 5 more' }))
    expect(screen.getAllByRole('link')).toHaveLength(30)
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull()
  })

  it('opens a payee on its rows, and a line with no payee opens nothing', () => {
    renderPage()
    open('Payees')
    expect(screen.queryByRole('button', { name: 'No payee' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Noodle House' }))
    expect(useReportStore.getState().drillDown).toMatchObject({
      kind: 'payee',
      payeeIds: ['p-noodle'],
      dispensable: true,
    })
    expect(screen.getByLabelText('Noodle House, share of spending')).toHaveAttribute('value', '25')
  })

  it('says which category ran out, and colours each change by its direction', () => {
    renderPage()
    open('Categories')
    const table = screen.getByRole('table', { name: 'Categories' })
    expect(rowsOf('Categories')[1]).toContain('-$30.00$30.00')
    expect(within(table).getByText('+30%')).toHaveClass('text-negative')
    expect(within(table).getByText('−45%')).toHaveClass('text-positive')
    fireEvent.click(screen.getByRole('button', { name: 'Hobbies' }))
    expect(useReportStore.getState().drillDown).toEqual({
      kind: 'category',
      label: 'Hobbies · Dispensable',
      scope: 'leaf',
      categoryIds: ['c-hobbies'],
      dispensable: true,
      startDate: '2026-04-01',
      endDate: '2026-05-31',
    })
  })

  it('masks every figure in privacy mode', () => {
    useAppStore.setState({ privacyMode: true })
    renderPage()
    for (const tab of ['Overview', 'Purchases', 'Payees', 'Categories']) {
      open(tab)
      expect(document.body.textContent).toContain(PRIVACY_MASK)
      expect(document.body.textContent).not.toMatch(/\$\d/)
    }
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
