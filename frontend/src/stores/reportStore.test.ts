/**
 * resolveGroupBy: tabs share one stored group-by, but not every tab can draw
 * every mode. "Payee" picked on the old Pareto reached the treemap as-is, which
 * silently drew group tiles under a highlighted Payee button — group names
 * where the user asked for payees.
 */
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  defaultFilters,
  essentialsDrill,
  expensesDrill,
  filterSupport,
  incomeDrill,
  liveReportTab,
  liveReportTabs,
  openedTabState,
  planSpentDrill,
  REPORT_TABS,
  RETIRED_REPORT_TABS,
  resolveGroupBy,
  resolveWhereItWentView,
  useReportMonths,
  useReportStore,
  type ReportFilters,
} from './reportStore'
import { REPORT_CATALOG } from '../components/reports/reportCatalog'
import { lastMonthWindow } from '../utils/dateWindow'
import { PERSIST_KEYS } from './persistKeys'
import { pinTimeZone } from '../test-utils/timeZone'

describe('resolveGroupBy', () => {
  it('keeps a mode the tab can draw', () => {
    expect(resolveGroupBy('where-it-went', 'payee')).toBe('payee')
    expect(resolveGroupBy('spending-trends', 'group')).toBe('group')
    expect(resolveGroupBy('spending-trends', 'category')).toBe('category')
  })

  it('falls back when a tab without payee data is handed payee', () => {
    expect(resolveGroupBy('spending-trends', 'payee')).toBe('group')
  })

  it('leaves tabs without a group-by control alone', () => {
    expect(resolveGroupBy('net-worth', 'payee')).toBe('payee')
  })
})

describe('incomeDrill', () => {
  // The Sankey's Income node drilled parent rows. A split paycheck of +1,000
  // pay and -300 fees is one +700 parent, so a node reading 1,000 opened a
  // list totalling 700. Income is leaf rows of the income class, everywhere.
  it('lists the leaf rows every income figure counts', () => {
    const window = { startDate: '2026-08-01', endDate: '2026-08-31' }
    expect(incomeDrill('Income', window)).toEqual({
      kind: 'month',
      label: 'Income',
      scope: 'leaf',
      activityClasses: ['income'],
      ...window,
    })
  })

  it('lists a clawed-back paycheck, which the Income figure nets', () => {
    // `direction: 'inflow'` dropped it, so the list was larger than the bar.
    expect(incomeDrill('Income', { startDate: '', endDate: '' }).direction).toBeUndefined()
  })
})

describe('expensesDrill', () => {
  const window = { startDate: '2026-08-01', endDate: '2026-08-31' }

  it('lists the leaf rows of the classes the report served', () => {
    // The classes are the server's (`expense_classes`, `counted_classes`).
    // They were a client copy, `spendingDrillClasses`, kept "in step" with
    // the server's by a comment.
    expect(expensesDrill('Expenses · 2026-08', window, ['spending'])).toEqual({
      kind: 'month',
      label: 'Expenses · 2026-08',
      scope: 'leaf',
      activityClasses: ['spending'],
      ...window,
    })
  })

  it('keeps the refunds, so the list totals the bar', () => {
    // Income vs Expenses passed `direction: 'outflow'`: a bar of 15,300 net
    // opened 19,400 of purchases with the 4,100 of refunds left out.
    expect(expensesDrill('Expenses', window, ['spending']).direction).toBeUndefined()
  })
})

describe('essentialsDrill', () => {
  it("is the spending drill, held to the Essential tier's rows", () => {
    const window = { startDate: '2026-08-01', endDate: '2026-08-31' }
    const target = { categoryIds: ['cat-1'] }
    expect(essentialsDrill('Rent', window, ['spending'], target)).toEqual({
      ...expensesDrill('Rent', window, ['spending'], target),
      necessityTier: 'essential',
    })
  })
})

describe('planSpentDrill', () => {
  const window = { startDate: '2026-08-01', endDate: '2026-08-31' }

  it("lists the plan ledger's spent rows of one category, by the server's rule", () => {
    expect(planSpentDrill({ categoryIds: ['cat-1'] }, 'Groceries · Aug', window)).toEqual({
      kind: 'category',
      label: 'Groceries · Aug',
      scope: 'leaf',
      categoryIds: ['cat-1'],
      planSpent: true,
      ...window,
    })
  })

  it('keeps the refunds, so the list totals the figure', () => {
    // Budget vs Actual, Plan vs Reality, Volatility and Anomalies each passed
    // `direction: 'outflow'`: a cell of 70 net opened 100 of purchases.
    expect(
      planSpentDrill({ categoryIds: ['cat-1'] }, 'Groceries', window).direction
    ).toBeUndefined()
  })

  it("opens a month total over the report's own scope, every category in it", () => {
    // A Plan vs Spent month total covers every category the report does: with
    // a tag scoped, the tag; with nothing scoped, no category filter at all.
    expect(planSpentDrill({ tagIds: ['t-1'] }, 'Aug 26', window)).toMatchObject({
      tagIds: ['t-1'],
      planSpent: true,
    })
    expect(planSpentDrill({}, 'Aug 26', window).categoryIds).toBeUndefined()
  })
})

describe('filterSupport', () => {
  // Where it went's modes read two reports. Every filter was lit in every mode
  // on the old Pareto, so a category picked in payee mode appeared to apply
  // while the bars ignored it.
  it('dims the payee filter where Where it went ranks categories or groups', () => {
    expect(filterSupport('where-it-went', 'category').payees).toBe(false)
    expect(filterSupport('where-it-went', 'group').payees).toBe(false)
    expect(filterSupport('where-it-went', 'category').categories).toBe(true)
    expect(filterSupport('where-it-went', 'group').views).toBe(true)
  })

  it('dims the category scope and the view where Where it went ranks payees', () => {
    const payee = filterSupport('where-it-went', 'payee')
    expect([payee.categories, payee.views, payee.payees]).toEqual([false, false, true])
  })

  it('leaves a tab without modes as declared', () => {
    expect(filterSupport('day-patterns', 'payee').categories).toBe(true)
  })
})

describe('resolveWhereItWentView', () => {
  it('draws the stored view in category and group mode', () => {
    expect(resolveWhereItWentView('treemap', 'category')).toBe('treemap')
    expect(resolveWhereItWentView('treemap', 'group')).toBe('treemap')
    expect(resolveWhereItWentView('table', 'group')).toBe('table')
  })

  it('draws the table in payee mode, which holds only the ranked 25', () => {
    // Twenty-five tiles would fill the whole area and read as all of it.
    expect(resolveWhereItWentView('treemap', 'payee')).toBe('table')
  })
})

/**
 * Breakdown, Pareto and Treemap became one report, Where it went. Their ids
 * live on in the persisted tab, in `?tab=` links, and in the starred list the
 * server stores without reading — each must reach the new report, showing
 * what the old tab showed.
 */
describe('retired report tabs', () => {
  const filters = (over: Partial<ReportFilters> = {}): ReportFilters => ({
    ...useReportStore.getState().filters,
    ...over,
  })

  it('points every retired id at a live tab, and no live id is retired', () => {
    const live = new Set<string>(REPORT_TABS.map((t) => t.id))
    for (const [id, retired] of Object.entries(RETIRED_REPORT_TABS)) {
      expect(live.has(retired.tab), id).toBe(true)
      expect(live.has(id), id).toBe(false)
    }
  })

  it('names the successor of each merged spending report', () => {
    expect(liveReportTab('spending-breakdown')).toBe('where-it-went')
    expect(liveReportTab('pareto')).toBe('where-it-went')
    expect(liveReportTab('treemap')).toBe('where-it-went')
    expect(liveReportTab('essentials')).toBe('essentials')
    expect(liveReportTab('debts')).toBeNull()
  })

  it('opens Pareto as the table in its own group-by, payee included', () => {
    for (const groupBy of ['group', 'category', 'payee'] as const) {
      expect(openedTabState('pareto', filters({ groupBy }))).toEqual({
        activeTab: 'where-it-went',
        whereItWentView: 'table',
      })
    }
  })

  it('opens the Treemap as the treemap, in the mode it was drawing', () => {
    expect(openedTabState('treemap', filters({ groupBy: 'category' }))).toEqual({
      activeTab: 'where-it-went',
      whereItWentView: 'treemap',
    })
    // It drew group tiles for a stored payee mode, having no payee data.
    expect(openedTabState('treemap', filters({ groupBy: 'payee' }))).toEqual({
      activeTab: 'where-it-went',
      whereItWentView: 'treemap',
      filters: { groupBy: 'group' },
    })
  })

  it('opens the Breakdown as the group table it was', () => {
    expect(openedTabState('spending-breakdown', filters({ groupBy: 'payee' }))).toEqual({
      activeTab: 'where-it-went',
      whereItWentView: 'table',
      filters: { groupBy: 'group' },
    })
  })

  it('maps the three plan reports to Plan vs Spent, with nothing to restate', () => {
    // Plan vs Spent reads the shared period, so none of the three carries a
    // setting across; opening one changes the tab and nothing else.
    for (const old of ['budget-actual', 'variance', 'plan-reality']) {
      expect(liveReportTab(old)).toBe('plan-vs-spent')
      expect(openedTabState(old, filters({ groupBy: 'payee' }))).toEqual({
        activeTab: 'plan-vs-spent',
      })
    }
  })

  it('has one catalog entry for each successor and none for a retired id', () => {
    expect(REPORT_CATALOG['plan-vs-spent'].summary).toBeTruthy()
    expect(REPORT_CATALOG['where-it-went'].summary).toBeTruthy()
    for (const old of Object.keys(RETIRED_REPORT_TABS)) expect(old in REPORT_CATALOG).toBe(false)
  })

  it('opens a live id as itself and nothing for an unknown one', () => {
    expect(openedTabState('seasonality', filters())).toEqual({ activeTab: 'seasonality' })
    expect(openedTabState('debts', filters())).toBeNull()
  })

  it('reads own keys only: an object prototype is not a report', () => {
    // A plain lookup answered `constructor` with `Object`, which the Where it
    // went helpers then opened as a tab named `undefined`.
    expect(liveReportTab('constructor')).toBeNull()
    expect(openedTabState('constructor', filters())).toBeNull()
    expect(openedTabState('toString', filters())).toBeNull()
  })

  it('maps a starred list to live tabs, once each, in the order starred', () => {
    // The server stores what the client sent and never reads it, so the old
    // ids are still in it. Dropping them lost the star; keeping them drew a
    // tab that no longer renders.
    expect(liveReportTabs(['essentials', 'pareto', 'net-worth', 'treemap', 'debts'])).toEqual([
      'essentials',
      'where-it-went',
      'net-worth',
    ])
    expect(liveReportTabs(['treemap', 'spending-breakdown', 'where-it-went'])).toEqual([
      'where-it-went',
    ])
    expect(liveReportTabs([])).toEqual([])
    // Both merges in one row: two plan stars are one, where the first stood.
    expect(
      liveReportTabs(['savings', 'budget-actual', 'pareto', 'plan-reality', 'plan-vs-spent'])
    ).toEqual(['savings', 'plan-vs-spent', 'where-it-went'])
  })

  describe('in the store', () => {
    afterEach(() => {
      useReportStore.setState({ activeTab: 'overview', whereItWentView: 'table' })
      useReportStore.getState().setFilters({ groupBy: 'category' })
      localStorage.removeItem(PERSIST_KEYS.reports)
    })

    const persisted = (activeTab: string, groupBy: string, whereItWentView?: string) =>
      localStorage.setItem(
        PERSIST_KEYS.reports,
        JSON.stringify({
          state: {
            activeTab,
            filters: { ...filters(), groupBy },
            ...(whereItWentView ? { whereItWentView } : {}),
          },
          version: 1,
        })
      )

    it('reopens a persisted Pareto tab as Where it went, keeping payee mode', async () => {
      persisted('pareto', 'payee', 'treemap')
      await useReportStore.persist.rehydrate()
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'where-it-went',
        'table',
        'payee',
      ])
    })

    it('reopens a persisted Treemap tab on the treemap view', async () => {
      persisted('treemap', 'category')
      await useReportStore.persist.rehydrate()
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'where-it-went',
        'treemap',
        'category',
      ])
    })

    it('reopens a persisted Breakdown tab on the group table', async () => {
      persisted('spending-breakdown', 'category', 'treemap')
      await useReportStore.persist.rehydrate()
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'where-it-went',
        'table',
        'group',
      ])
    })

    it('leaves a live persisted tab and its view alone', async () => {
      persisted('where-it-went', 'group', 'treemap')
      await useReportStore.persist.rehydrate()
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'where-it-went',
        'treemap',
        'group',
      ])
    })

    it('opens a retired id from a link with its settings, and refuses an unknown one', () => {
      useReportStore.getState().setFilters({ groupBy: 'payee' })
      expect(useReportStore.getState().openTab('treemap')).toBe(true)
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'where-it-went',
        'treemap',
        'group',
      ])
      expect(useReportStore.getState().openTab('debts')).toBe(false)
      expect(useReportStore.getState().activeTab).toBe('where-it-went')
    })

    it('opens a link to a plan-family report as Plan vs Spent, leaving the filters', () => {
      useReportStore.getState().setFilters({ groupBy: 'payee' })
      expect(useReportStore.getState().openTab('variance')).toBe(true)
      const s = useReportStore.getState()
      expect([s.activeTab, s.whereItWentView, s.filters.groupBy]).toEqual([
        'plan-vs-spent',
        'table',
        'payee',
      ])
    })
  })
})

/**
 * The default report window is "this month so far". It was built as
 * `toISOString().slice(0, 10)` of a local month-start, which east of
 * Greenwich is the last day of the PREVIOUS month — at 00:30 on 1 September
 * in Berlin the reports asked the server for 31 August onwards, a day nobody
 * chose. Pinned to Berlin just after midnight on the 1st, the one moment that
 * shows it; in UTC the two versions agree.
 */
describe('the default period ahead of Greenwich', () => {
  pinTimeZone('Europe/Berlin')
  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults to the last complete month, on the local 1st too', () => {
    // A month in progress is half a month: the Overview opened on "This
    // Month" and read "105% over income" with one paycheck of two in.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 1, 0, 30))

    const { startDate, endDate } = defaultFilters()
    expect(startDate).toBe('2026-08-01')
    expect(endDate).toBe('2026-08-31')
  })

  it("is the same value as the date picker's Last Month preset", () => {
    // The picker highlights a preset by string equality; a third spelling of
    // "last month" that drifted would leave the default matching no preset.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 17, 12, 0))

    const { startDate, endDate } = defaultFilters()
    expect({ start: startDate, end: endDate }).toEqual(lastMonthWindow())
    expect(lastMonthWindow()).toEqual({ start: '2026-08-01', end: '2026-08-31' })
  })

  it('moves a range stored before the default changed onto the new default once', async () => {
    // A stored range is dates, not a preset: "This Month" saved last week
    // would otherwise stay a running month on every visit.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 17, 12, 0))
    localStorage.setItem(
      PERSIST_KEYS.reports,
      JSON.stringify({
        state: { filters: { startDate: '2026-09-01', endDate: '2026-09-10' } },
        version: 0,
      })
    )
    await useReportStore.persist.rehydrate()
    const { startDate, endDate } = useReportStore.getState().filters
    expect({ startDate, endDate }).toEqual({ startDate: '2026-08-01', endDate: '2026-08-31' })
    localStorage.removeItem(PERSIST_KEYS.reports)
  })
})

describe('a stored tab of a retired report', () => {
  afterEach(() => {
    localStorage.removeItem(PERSIST_KEYS.reports)
  })

  async function rehydrateWith(activeTab: string) {
    localStorage.setItem(PERSIST_KEYS.reports, JSON.stringify({ state: { activeTab }, version: 1 }))
    await useReportStore.persist.rehydrate()
    return useReportStore.getState().activeTab
  }

  it.each(['budget-actual', 'variance', 'plan-reality'])(
    'opens Plan vs Spent for %s',
    async (old) => {
      // It fell to the Overview: the page's stale-id guard knew only that the
      // id was gone, not what replaced it.
      expect(await rehydrateWith(old)).toBe('plan-vs-spent')
    }
  )

  it('keeps a live tab, and drops an unknown one to the Overview', async () => {
    expect(await rehydrateWith('essentials')).toBe('essentials')
    expect(await rehydrateWith('debts')).toBe('overview')
  })
})

/** A range that ends today is a day old tomorrow. Stored as dates alone it
 *  matched no button on the next visit, so the picker said Custom. */
describe('the stored date range on a later visit', () => {
  afterEach(() => {
    vi.useRealTimers()
    useReportStore.setState({ filters: defaultFilters() })
  })

  async function reopen(filters: Record<string, unknown>) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 18, 12))
    localStorage.setItem(
      PERSIST_KEYS.reports,
      JSON.stringify({ state: { activeTab: 'overview', filters }, version: 1 })
    )
    await useReportStore.persist.rehydrate()
    const { startDate, endDate, datePreset } = useReportStore.getState().filters
    return { startDate, endDate, datePreset }
  }

  it('moves Year to Date on to today', async () => {
    expect(
      await reopen({
        startDate: '2026-01-01',
        endDate: '2026-09-17',
        datePreset: 'year-to-date',
      })
    ).toEqual({ startDate: '2026-01-01', endDate: '2026-09-18', datePreset: 'year-to-date' })
  })

  it('leaves dates someone typed alone', async () => {
    const typed = { startDate: '2026-02-03', endDate: '2026-02-09', datePreset: null }
    expect(await reopen(typed)).toEqual(typed)
  })

  it('claims no preset for a range stored before presets were', async () => {
    expect(await reopen({ startDate: '2026-02-03', endDate: '2026-02-09' })).toEqual({
      startDate: '2026-02-03',
      endDate: '2026-02-09',
      datePreset: null,
    })
  })
})

describe('the period every report shares', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 18, 12))
    useReportStore.setState({ filters: defaultFilters() })
  })
  afterEach(() => {
    vi.useRealTimers()
    localStorage.removeItem(PERSIST_KEYS.reports)
    useReportStore.setState({ filters: defaultFilters() })
  })
  const months = () => renderHook(() => useReportMonths()).result.current

  it('is the months a by-the-month report asks for', () => {
    useReportStore
      .getState()
      .setFilters({ startDate: '2026-03-01', endDate: '2026-08-31', datePreset: 'last-6' })
    expect(months()).toBe(6)
  })

  it('falls back to twelve where it cannot be drawn, and stays chosen', () => {
    expect(months()).toBe(12)
    expect(useReportStore.getState().filters.datePreset).toBe('last-month')
  })

  it('survives Reset, which clears only what narrows a report', () => {
    const period = {
      startDate: '2026-03-01',
      endDate: '2026-08-31',
      datePreset: 'last-6' as const,
    }
    useReportStore.getState().setFilters({ ...period, payeeIds: ['p1'] })
    useReportStore.getState().resetFilters()
    expect(useReportStore.getState().filters).toMatchObject({ ...period, payeeIds: [] })
  })

  it('opens on Last Month by name when nothing was stored', async () => {
    // Stored with no name, its dates never moved on: in October, the default
    // would still have been August, as custom dates.
    localStorage.removeItem(PERSIST_KEYS.reports)
    await useReportStore.persist.rehydrate()
    expect(useReportStore.getState().filters.datePreset).toBe('last-month')
  })
})

describe('a period left open past midnight', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 8, 30, 23))
  })
  afterEach(() => vi.useRealTimers())
  const { setFilters, setDrillDown, followToday } = useReportStore.getState()
  const dates = () => {
    const { startDate, endDate } = useReportStore.getState().filters
    return [startDate, endDate]
  }
  const drill = { kind: 'month', label: 'September' } as never

  it('moves a named period on to today', () => {
    setFilters({ startDate: '2026-06-01', endDate: '2026-08-31', datePreset: 'last-3' })
    vi.setSystemTime(new Date(2026, 9, 1, 8))
    followToday()
    expect(dates()).toEqual(['2026-07-01', '2026-09-30'])
  })

  it('leaves typed dates alone', () => {
    setFilters({ startDate: '2026-02-03', endDate: '2026-02-09', datePreset: null })
    vi.setSystemTime(new Date(2026, 9, 1, 8))
    followToday()
    expect(dates()).toEqual(['2026-02-03', '2026-02-09'])
  })

  it('keeps an open drill when nothing moved', () => {
    setFilters({ startDate: '2026-06-01', endDate: '2026-08-31', datePreset: 'last-3' })
    setDrillDown(drill)
    followToday()
    expect(useReportStore.getState().drillDown).toBe(drill)
  })
})
