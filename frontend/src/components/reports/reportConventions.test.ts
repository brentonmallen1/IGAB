import { describe, expect, it } from 'vitest'
import { REPORT_TABS, TAB_FILTER_SUPPORT } from '../../stores/reportStore'

const SOURCES = import.meta.glob<string>(['./**/*.tsx', '!./**/*.test.tsx'], {
  query: '?raw',
  import: 'default',
  eager: true,
})
const all = Object.values(SOURCES)

describe('what every report shares', () => {
  it.each(REPORT_TABS.map((t) => t.id))('%s is headed by its name in the list', (id) => {
    // "Cash Projection" opened from "Projection" and "Largest transactions"
    // from "Timeline". ReportTitle reads the name off the list; exactly one
    // page may claim each.
    const titled = all.filter((source) => source.includes(`<ReportTitle report="${id}"`))
    expect(titled).toHaveLength(1)
  })

  it('draws every table with the one Table', () => {
    // Six hand-built ones had five paddings, three header styles and two ways
    // to sort. The two grids are charts whose marks are cells; the overview
    // dialog's is a list of reports that turns into cards on a phone.
    const own = Object.entries(SOURCES).filter(([, source]) => source.includes('<table'))
    expect(own.map(([file]) => file).sort()).toEqual([
      './ReportsOverviewDialog.tsx',
      './charts/PlanVsSpentReport.tsx',
      './charts/SeasonalityHeatmap.tsx',
    ])
  })

  it('takes the period from the one picker, which only the two bars mount', () => {
    // Sixteen reports mounted a months select of their own, beside the nine
    // that read the bar's dates, and the two never agreed.
    const mounts = Object.entries(SOURCES).filter(([, source]) => source.includes('<PeriodPicker'))
    expect(mounts.map(([file]) => file).sort()).toEqual([
      './ReportFilters/ReportFiltersBar.tsx',
      './ReportsMobileChrome.tsx',
    ])
  })

  it.each(REPORT_TABS.map((t) => t.id))('%s says how it reads the period', (id) => {
    const source = all.find((text) => text.includes(`<ReportTitle report="${id}"`))!
    expect(source.includes('useReportMonths()')).toBe(TAB_FILTER_SUPPORT[id].period === 'months')
  })

  it('states the days a list of months covers, never its first and last entries', () => {
    // Points are dated the 1st of their month, so four reports said a period
    // through September ended on September 1.
    const own = Object.entries(SOURCES).filter(([, source]) =>
      /<ReportPeriod[^>]*\.at\(-1\)/.test(source)
    )
    // Projection's points are days.
    expect(own.map(([file]) => file)).toEqual(['./charts/CashProjectionReport.tsx'])
  })

  it('draws every legend with ChartLegend, never the chart library’s own', () => {
    expect(all.length).toBeGreaterThan(REPORT_TABS.length)
    const own = Object.entries(SOURCES).filter(([, source]) =>
      /\bLegend\b[^}]*\} from 'recharts'/.test(source)
    )
    expect(own.map(([file]) => file)).toEqual([])
  })
})
