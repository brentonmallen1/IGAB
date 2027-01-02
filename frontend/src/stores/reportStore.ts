import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { PERSIST_KEYS } from './persistKeys'
import { useMemo } from 'react'
import type { ReportScope } from '../api/reports'
import type { DrillScope } from '../components/reports/drillScope'
import type { RunwayMoney, RunwaySpending } from '../types'
import { lastMonthWindow } from '../utils/dateWindow'
import {
  currentSpan,
  MONTHS_FALLBACK,
  presetFor,
  wholeMonths,
  type DatePresetId,
} from '../utils/datePresets'

export type ReportTab =
  | 'overview'
  | 'net-worth'
  | 'account-composition'
  | 'income-expense'
  | 'burn-rate'
  | 'cash-flow'
  | 'projection'
  | 'plan-vs-spent'
  | 'volatility'
  | 'where-it-went'
  | 'seasonality'
  | 'payees'
  | 'day-patterns'
  | 'timeline'
  | 'liabilities'
  | 'subscriptions'
  | 'savings'
  | 'savings-rate'
  | 'essentials'
  | 'emergency-fund'
  | 'anomalies'
  | 'spending-trends'
  | 'category-history'
  | 'income-sources'
  | 'income-split'
  | 'dispensable'
  | 'wishlist'

export type TabGroup = 'overview' | 'financial' | 'cashflow' | 'budget' | 'spending' | 'insights'

export interface TabDef {
  id: ReportTab
  label: string
  group: TabGroup
}

export const REPORT_TABS: TabDef[] = [
  { id: 'overview', label: 'Overview', group: 'overview' },
  { id: 'net-worth', label: 'Net Worth', group: 'financial' },
  { id: 'account-composition', label: 'Account Composition', group: 'financial' },
  { id: 'liabilities', label: 'Liabilities', group: 'financial' },
  { id: 'savings', label: 'Savings', group: 'financial' },
  { id: 'savings-rate', label: 'Savings Rate', group: 'financial' },
  { id: 'essentials', label: 'Essentials', group: 'financial' },
  { id: 'income-split', label: 'Income Split', group: 'financial' },
  { id: 'emergency-fund', label: 'Emergency Fund', group: 'financial' },
  { id: 'income-expense', label: 'Income vs Expenses', group: 'cashflow' },
  { id: 'income-sources', label: 'Income by Source', group: 'cashflow' },
  { id: 'wishlist', label: 'Wishlist', group: 'spending' },
  { id: 'burn-rate', label: 'Burn Rate', group: 'cashflow' },
  { id: 'cash-flow', label: 'Cash Flow', group: 'cashflow' },
  { id: 'projection', label: 'Projection', group: 'cashflow' },
  { id: 'plan-vs-spent', label: 'Plan vs Spent', group: 'budget' },
  { id: 'category-history', label: 'Category History', group: 'budget' },
  { id: 'volatility', label: 'Volatility', group: 'budget' },
  { id: 'spending-trends', label: 'Spending Trends', group: 'spending' },
  { id: 'where-it-went', label: 'Where it went', group: 'spending' },
  { id: 'seasonality', label: 'Seasonality', group: 'spending' },
  { id: 'subscriptions', label: 'Subscriptions', group: 'spending' },
  { id: 'dispensable', label: 'Dispensable', group: 'spending' },
  { id: 'anomalies', label: 'Anomalies', group: 'insights' },
  { id: 'payees', label: 'Payees', group: 'insights' },
  { id: 'day-patterns', label: 'Day Patterns', group: 'insights' },
  { id: 'timeline', label: 'Timeline', group: 'insights' },
]

export const TAB_GROUPS: { id: TabGroup; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'financial', label: 'Financial State' },
  { id: 'cashflow', label: 'Cash Flow' },
  { id: 'budget', label: 'Budget' },
  { id: 'spending', label: 'Spending' },
  { id: 'insights', label: 'Insights' },
]

/** Get the group a tab belongs to */
export function getTabGroup(tabId: ReportTab): TabGroup {
  const tab = REPORT_TABS.find((t) => t.id === tabId)
  return tab?.group ?? 'overview'
}

/** Get all tabs in a group */
export function getGroupTabs(groupId: TabGroup): TabDef[] {
  return REPORT_TABS.filter((t) => t.group === groupId)
}

export type GroupBy = 'group' | 'category' | 'payee'

/** The drill-down behind a figure that nets one set of classes over a window:
 *  every leaf row of those classes, whichever way it went.
 *
 *  **No direction.** The figures net: Expenses is spending less its refunds,
 *  Income is pay less a clawback. An `outflow` filter dropped the refunds, so
 *  a $15,300 Expenses bar opened a list of $19,400 of purchases; `inflow` did
 *  the same to a clawed-back paycheck under Income. Refunds list as positive
 *  rows and the panel's total is the bar's. */
function netClassDrill(
  label: string,
  activityClasses: string[],
  window: { startDate: string; endDate: string }
): DrillDownContext {
  return { kind: 'month', label, scope: 'leaf', activityClasses, ...window }
}

/** The drill-down behind an Income figure: the rows every income figure
 *  counts, which is `INCOME_ROW` on the server — leaf rows of the income
 *  class. Parent rows are the wrong shape: a split paycheck of +1,000 pay and
 *  -300 fees is one +700 parent, so the Sankey's Income node, reading 1,000,
 *  opened a list totalling 700. One builder, because Income vs Expenses and
 *  the Sankey both open it. */
export function incomeDrill(
  label: string,
  window: { startDate: string; endDate: string },
  /** One source's rows; every source's when left out. */
  payeeId?: string
): DrillDownContext {
  return {
    ...netClassDrill(label, ['income'], window),
    ...(payeeId ? { payeeIds: [payeeId] } : {}),
  }
}

/** The drill-down behind a spending figure: every leaf row of the classes
 *  the report served as counted (`counted_classes`, or Income vs Expenses'
 *  `expense_classes`), whichever way it went — spending is net of refunds.
 *
 *  The classes are the server's. They were a client copy,
 *  `spendingDrillClasses`, under a comment asking the next reader to keep it
 *  in step with the server's; a copy that is right today is a list that
 *  totals differently from its bar the day the class set moves. Leaf rows,
 *  because classes live on leaves, not on a split parent. */
export function expensesDrill(
  label: string,
  window: { startDate: string; endDate: string },
  classes: string[],
  /** The categories the figure covers, or the report's own scope; every
   *  category when left out. */
  target: DrillScope & { noCategory?: true } = {}
): DrillDownContext {
  return { ...netClassDrill(label, classes, window), ...target }
}

/** The drill-down behind an Essentials figure: its categories' rows in the
 *  Essential tier — every category's for a month's total. By tier as well as
 *  category: debt payments join it by class, and a category's other rows do
 *  not. */
export function essentialsDrill(...args: Parameters<typeof expensesDrill>): DrillDownContext {
  return { ...expensesDrill(...args), necessityTier: 'essential' }
}

/** The drill-down behind a plan-family Spent figure — a Plan vs Spent cell,
 *  total or month total, Volatility, Anomalies: the rows the plan ledger
 *  counts as spent (served as `plan_spent`) in the scope the figure covers,
 *  whichever way they went. One category for a cell or a row's total; the
 *  report's own scope (`drillScope`) for a month total, which covers every
 *  category the report does.
 *
 *  They each sent `direction: 'outflow'` and the category, which is not what
 *  the figure counts: it nets refunds, so a refund-heavy month opened a list
 *  totalling more than its cell; it counts a Savings envelope's transfer out,
 *  which an outflow list of the category happens to hold but a class filter
 *  would not; and it never counts a brokerage transfer out of an untagged
 *  envelope, which the outflow list did. The rule is the server's, as the
 *  spending reports' classes are — one builder, because four charts open it. */
export function planSpentDrill(
  target: DrillScope,
  label: string,
  window: { startDate: string; endDate: string }
): DrillDownContext {
  return {
    kind: 'category',
    label,
    scope: 'leaf',
    ...target,
    planSpent: true,
    ...window,
  }
}

export interface TabFilterSupport {
  /** Whether the tab can roll up by a saved view's groups instead of the
   *  budget's own. Only the group-capable ones — everything else has no group
   *  dimension for a view to change. */
  views?: boolean
  /** How the tab reads the shared period: any `dates`, whole `months` counted
   *  back from the last complete one (see `wholeMonths`), or not at all. */
  period: 'dates' | 'months' | null
  categories: boolean
  payees: boolean
  accounts: boolean
  groupBy: boolean
  /** Which modes the tab can actually draw. Omitted = all three. The stored
   *  groupBy is shared across tabs, so a mode picked on one tab can be one
   *  another cannot draw — see resolveGroupBy. */
  groupByModes?: GroupBy[]
  /** What a mode changes about the filters above, for a tab whose modes read
   *  different reports — see `filterSupport`. */
  byMode?: Partial<Record<GroupBy, Partial<Omit<TabFilterSupport, 'byMode'>>>>
}

/** Which shared filters each report actually consumes — the filter bar dims
 * the rest so filters never silently appear to apply. */
export const TAB_FILTER_SUPPORT: Record<ReportTab, TabFilterSupport> = {
  overview: { period: 'dates', categories: false, payees: false, accounts: false, groupBy: false },
  'net-worth': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'savings-rate': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'account-composition': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  liabilities: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'income-expense': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'burn-rate': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'cash-flow': {
    period: 'dates',
    categories: false,
    payees: false,
    accounts: true,
    groupBy: false,
  },
  projection: { period: null, categories: false, payees: false, accounts: false, groupBy: false },
  // The category scope Budget vs Actual took.
  'plan-vs-spent': {
    period: 'months',
    categories: true,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  volatility: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  // Its modes read two reports. Category and group read the grouped
  // rollup, which takes the category scope and a view but no payees; payee
  // mode reads Payee Analysis, which takes payees and neither of the others.
  // All five were lit in every mode, so a category picked in payee mode
  // appeared to apply while the rows ignored it.
  'where-it-went': {
    period: 'dates',
    categories: true,
    payees: true,
    accounts: true,
    groupBy: true,
    views: true,
    byMode: {
      category: { payees: false },
      group: { payees: false },
      payee: { categories: false, views: false },
    },
  },
  seasonality: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  subscriptions: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  savings: { period: 'months', categories: false, payees: false, accounts: false, groupBy: false },
  essentials: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  // Its scope is the Essential
  // tag and the Guide's emergency-fund binding, neither of which the shared
  // category/payee/account filters can narrow without making the coverage
  // figure mean something else.
  'emergency-fund': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  anomalies: {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  payees: { period: 'dates', categories: false, payees: true, accounts: true, groupBy: false },
  'spending-trends': {
    period: 'dates',
    categories: true,
    payees: false,
    accounts: true,
    groupBy: true,
    groupByModes: ['group', 'category'],
  },
  'category-history': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  'income-sources': {
    period: 'months',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  // The period, and nothing else: a category, payee or account
  // filter would change what a share of take-home means.
  'income-split': {
    period: 'dates',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  // The period only: its scope is the Dispensable tag, and the
  // previous window it compares against is the same length as the range.
  dispensable: {
    period: 'dates',
    categories: false,
    payees: false,
    accounts: false,
    groupBy: false,
  },
  wishlist: { period: null, categories: false, payees: false, accounts: false, groupBy: false },
  'day-patterns': {
    period: 'dates',
    categories: true,
    payees: false,
    accounts: true,
    groupBy: false,
  },
  timeline: { period: 'dates', categories: true, payees: false, accounts: true, groupBy: false },
}

/** Which filters a tab applies in the mode it is drawing — what the filter
 *  bar dims and what the phone's chip counts. `TAB_FILTER_SUPPORT` with the
 *  tab's `byMode` overrides for its resolved mode. */
export function filterSupport(tab: ReportTab, groupBy: GroupBy): TabFilterSupport {
  const support = TAB_FILTER_SUPPORT[tab]
  if (!support.byMode) return support
  return { ...support, ...support.byMode[resolveGroupBy(tab, groupBy)] }
}

/** The mode a tab actually draws for the stored preference.

Tabs share one stored groupBy, so "Payee" picked on Where it went arrives at
Spending Trends, which has no payee data. Before this resolver the old
treemap silently drew group tiles under a highlighted Payee button — group
names where the user asked for payees. Fall back to the tab's first mode, and
never write the fallback to the store: the preference should survive the
detour and still mean payee when the user returns to a tab that can draw it. */
export function resolveGroupBy(tab: ReportTab, groupBy: GroupBy): GroupBy {
  const support = TAB_FILTER_SUPPORT[tab]
  const modes = support.groupByModes
  if (!support.groupBy || !modes || modes.includes(groupBy)) return groupBy
  return modes[0]
}

/** How Where it went draws its rows: the ranked table, or the same rows as a
 *  treemap. A view of one row set, never a second query. */
export type WhereItWentView = 'table' | 'treemap'

/** The view Where it went actually draws for the stored preference.
 *
 *  A treemap's area is a line's share of what is drawn, so it needs every
 *  line. Payee mode holds only the ranked top 25 of what can be hundreds of
 *  payees — their tiles would fill the whole area and read as all of the
 *  spending. Payee mode draws the table, and, like `resolveGroupBy`, the
 *  fallback is never written back: the treemap is still there on return to a
 *  category or group mode. */
export function resolveWhereItWentView(view: WhereItWentView, groupBy: GroupBy): WhereItWentView {
  return groupBy === 'payee' ? 'table' : view
}

/** The settings a retired tab id restates in its successor's terms. */
type RetiredSettings = Partial<Pick<ReportState, 'whereItWentView'>> & {
  filters?: Partial<ReportFilters>
}

/**
 * A report tab that no longer exists, and where its readers go instead.
 *
 * Ids outlive their tabs in three places: the persisted `activeTab`, a
 * `?tab=` link, and the starred list the server stores without reading
 * (`services/report_favorites.py`). Each one resolves through this map, so a
 * merged report does not strand a reader on the Overview or silently drop a
 * star. `settings` restates what the old tab was showing — applied when the
 * old id is opened, never to a star, which names a report and not a mode.
 */
export interface RetiredTab {
  tab: ReportTab
  settings?: (filters: ReportFilters) => RetiredSettings
}

export const RETIRED_REPORT_TABS: Readonly<Record<string, RetiredTab>> = {
  // Income Split is both, beside the 50/30/20 rule: Cost of Living is its
  // Needs plus the committed part of Wants, Discretionary the chosen part.
  // Each read a months selector of its own; the split reads the shared range
  // picker, so there is no setting to restate.
  'cost-of-living': { tab: 'income-split' },
  discretionary: { tab: 'income-split' },
  // Plan vs Spent is Budget vs Actual, Cumulative Variance and Plan vs
  // Reality made one report: the three were one dataset at three grains, with
  // identical twelve-month totals and synonym titles. It reads the shared
  // period, so none of them has a setting to restate.
  'budget-actual': { tab: 'plan-vs-spent' },
  variance: { tab: 'plan-vs-spent' },
  'plan-reality': { tab: 'plan-vs-spent' },
  // Breakdown, Pareto and Treemap read one endpoint and showed the same rows
  // three ways — a donut, bars under a running share, tiles. One report now
  // (`WhereItWentReport`); each old id opens it the way it looked.
  //
  // Breakdown opened on groups, and a group opened its categories.
  'spending-breakdown': {
    tab: 'where-it-went',
    settings: () => ({ whereItWentView: 'table', filters: { groupBy: 'group' } }),
  },
  // Pareto ranked in the stored mode, payee included.
  pareto: { tab: 'where-it-went', settings: () => ({ whereItWentView: 'table' }) },
  // The treemap drew group tiles for a stored payee mode — it had no payee
  // data — so group tiles are what its reader was looking at.
  treemap: {
    tab: 'where-it-went',
    settings: (filters) => ({
      whereItWentView: 'treemap',
      ...(filters.groupBy === 'payee' ? { filters: { groupBy: 'group' as const } } : {}),
    }),
  },
}

const KNOWN_TABS: ReadonlySet<string> = new Set(REPORT_TABS.map((t) => t.id))

/** The retired entry an id names, if any. Own keys only: a plain object
 *  lookup answers `constructor` with `Object`, which `openedTabState` would
 *  have opened as a tab named `undefined`. */
function retiredTab(id: string): RetiredTab | null {
  return Object.hasOwn(RETIRED_REPORT_TABS, id) ? RETIRED_REPORT_TABS[id] : null
}

/** The live tab an id names — itself, or a retired id's successor — or null
 *  for an id this build has never heard of. */
export function liveReportTab(id: string): ReportTab | null {
  if (KNOWN_TABS.has(id)) return id as ReportTab
  return retiredTab(id)?.tab ?? null
}

/** A stored list of tab ids — the starred row — as live tabs: a retired id
 *  becomes its successor, an unknown id drops out, and where two old ids now
 *  name one report the first keeps its place. Order is the user's, as
 *  `toggleFavorite` keeps it. */
export function liveReportTabs(ids: readonly string[]): ReportTab[] {
  const out: ReportTab[] = []
  for (const id of ids) {
    const tab = liveReportTab(id)
    if (tab !== null && !out.includes(tab)) out.push(tab)
  }
  return out
}

/** What opening `id` sets: the live tab, plus what a retired id's tab was
 *  showing. Null for an id this build does not know. Pure, so the persisted
 *  state and a `?tab=` link resolve an old id by one rule. */
export function openedTabState(
  id: string,
  filters: ReportFilters
): (Pick<ReportState, 'activeTab'> & RetiredSettings) | null {
  if (KNOWN_TABS.has(id)) return { activeTab: id as ReportTab }
  const retired = retiredTab(id)
  if (retired === null) return null
  return { activeTab: retired.tab, ...retired.settings?.(filters) }
}

export interface ReportFilters {
  startDate: string
  endDate: string
  /** The named range the dates came from; null for dates typed in. It is what
   *  the picker lights, and what moves the dates on to today next visit. */
  datePreset: DatePresetId | null
  /** The three ways of saying which categories a report is about. They UNION
   *  on the server (`services/report_scope.py`): each one adds to the scope,
   *  because three controls side by side read as "and also this", and
   *  narrowing twice by accident is a worse surprise than widening. */
  categoryIds: string[]
  /** Categories carrying any of these tags join the scope. Dynamic by nature —
   *  no saved row, so tagging a category later widens the report with nothing
   *  to keep in step. */
  tagIds: string[]
  /** A saved filter's effective set: its named categories plus everything
   *  carrying its tags, resolved server-side by the same call the budget page
   *  makes. null = none chosen. */
  filterId: string | null
  payeeIds: string[]
  accountIds: string[]
  groupBy: GroupBy
  /** Roll up by this view's arrangement. null = the budget's own groups.
   *  Deliberately NOT part of the scope above: a view is an arrangement and a
   *  scope is a predicate, and both can be on at once. */
  viewId: string | null
}

/** Fully-resolved drill-down request; charts resolve ids and the date window
 * at click time so the panel needs no chart-specific knowledge. */
export interface DrillDownContext {
  kind: 'category' | 'category-group' | 'payee' | 'month' | 'day-of-week'
  label: string
  /** leaf = category-keyed charts (split children as rows); parent = payee/month charts */
  scope: 'leaf' | 'parent'
  direction?: 'outflow' | 'inflow'
  categoryIds?: string[]
  payeeIds?: string[]
  /** The other two scope axes, for a drill opened from a chart that had no
   *  category ids of its own — see `components/reports/drillScope.ts` for why
   *  a chart WITH its own ids must not send these. */
  tagIds?: string[]
  filterId?: string | null
  /** Rows with no category, for a bucket that is defined by their absence
   *  (served as `no_category`). An empty `categoryIds` cannot say this — it
   *  filters nothing and lists the whole window, which is worse than not
   *  offering the drill at all. Not the register's Uncategorized filter: that
   *  is the needs-a-category rule, which leaves out rows before an account's
   *  budget start and rows on tracking accounts that a report bucket counted. */
  noCategory?: boolean
  dayOfWeek?: number
  /** Activity classes the originating chart counted. A chart that means
   *  "spending" must say so, or its drill lists savings and debt too — an
   *  $800 bar opening a panel that totals $1,800. */
  activityClasses?: string[]
  /** A necessity tier the chart rolled up (served as `necessity_tier`). Its
   *  membership is per row — debt principal by class — so categories and
   *  classes alone list rows the bar never counted. */
  necessityTier?: string
  /** Only discretionary spending (served as `discretionary`): the
   *  Discretionary report's lines are cut by tag and class, so their category
   *  ids alone list rows the line never counted. */
  discretionary?: boolean
  /** Only Dispensable spending (served as `dispensable`): spending-class leaf
   *  rows in an envelope tagged Dispensable — backend `DISPENSABLE_ROW`. */
  dispensable?: boolean
  /** Only the rows a plan report counts as spent (served as `plan_spent`) —
   *  see `planSpentDrill`. */
  planSpent?: boolean
  startDate: string
  endDate: string
}

interface ReportState {
  activeTab: ReportTab
  filters: ReportFilters
  /** Whether the nav is showing the starred reports rather than a group.
   *
   *  A stored flag rather than a seventh `TabGroup`, because a starred report
   *  keeps its real group — the row has to survive picking a report that
   *  belongs to Spending without flipping the nav to Spending. It holds only
   *  while the active tab is actually starred (`reportNav`), so unstarring
   *  the one you are on needs no separate cleanup. */
  navFavorites: boolean
  /** The category Category History shows. It lived in the report's own
   *  `useState`, so leaving the tab — or reloading — dropped it and the report
   *  opened on "Pick a category…" every time, for a report nobody reads
   *  without one. Persisted, like the range. An id that no longer names a
   *  category simply finds nothing and the picker asks again. */
  historyCategoryId: string
  /** The Cash Projection's "If income stopped" choice — what a month costs
   *  and what money counts. null until someone picks: the page opens on the
   *  served default (the Overview's runway), so an unpicked store never
   *  disagrees with the card beside it. Persisted, like the range. */
  runwaySpending: RunwaySpending | null
  runwayMoney: RunwayMoney | null
  /** Where it went's table or treemap. Persisted, like the range: someone who
   *  reads the treemap finds the treemap next time. */
  whereItWentView: WhereItWentView
  /** Asset ids the Net Worth report leaves out (`exclude_assets`), per
   *  budget, so a choice made in one budget never rewrites another's.
   *  Persisted, like the range; an id since deleted names nothing on the
   *  server and changes nothing. */
  netWorthLeftOut: Record<string, string[]>
  drillDown: DrillDownContext | null

  setActiveTab: (tab: ReportTab) => void
  /** Open a tab by an id from outside the store — a `?tab=` link — which may
   *  name a retired tab (`RETIRED_REPORT_TABS`). False when no tab answers. */
  openTab: (id: string) => boolean
  setWhereItWentView: (view: WhereItWentView) => void
  setNetWorthLeftOut: (budgetId: string, ids: string[]) => void
  setNavFavorites: (on: boolean) => void
  setHistoryCategoryId: (id: string) => void
  setRunwaySpending: (spending: RunwaySpending) => void
  setRunwayMoney: (money: RunwayMoney) => void
  setFilters: (filters: Partial<ReportFilters>) => void
  /** Move a named period's dates on to today. An installed app can stay open
   *  past midnight, and "Year to Date" went on ending yesterday until the next
   *  launch. Dates typed in stay. */
  followToday: () => void
  setDrillDown: (ctx: DrillDownContext | null) => void
  /** Clears what narrows a report. The period stays: every report shares it,
   *  and it is not a filter anyone would think they were clearing. */
  resetFilters: () => void
}

export function defaultFilters(): ReportFilters {
  const { start, end } = lastMonthWindow()
  return {
    startDate: start,
    endDate: end,
    datePreset: 'last-month',
    categoryIds: [],
    tagIds: [],
    filterId: null,
    payeeIds: [],
    accountIds: [],
    groupBy: 'category',
    viewId: null,
  }
}

/** The chosen period's dates as of today. */
function spanToday(f: ReportFilters): Pick<ReportFilters, 'startDate' | 'endDate'> {
  const { start, end } = currentSpan(f.datePreset, { start: f.startDate, end: f.endDate })
  return { startDate: start, endDate: end }
}

/** What the store keeps between visits (`partialize`). */
type PersistedReports = Pick<ReportState, 'activeTab' | 'filters' | 'navFavorites'>

export const useReportStore = create<ReportState>()(
  persist(
    (set, get) => ({
      activeTab: 'overview',
      filters: defaultFilters(),
      navFavorites: false,
      historyCategoryId: '',
      runwaySpending: null,
      runwayMoney: null,
      whereItWentView: 'table',
      netWorthLeftOut: {},
      drillDown: null,

      setActiveTab: (tab) => set({ activeTab: tab, drillDown: null }),
      openTab: (id) => {
        const opened = openedTabState(id, get().filters)
        if (opened === null) return false
        const { filters, ...rest } = opened
        set((s) => ({ ...rest, filters: { ...s.filters, ...filters }, drillDown: null }))
        return true
      },
      // The same rows either way, so an open drill still lists what it did.
      setWhereItWentView: (view) => set({ whereItWentView: view }),
      setNetWorthLeftOut: (budgetId, ids) =>
        set((s) => ({ netWorthLeftOut: { ...s.netWorthLeftOut, [budgetId]: ids } })),
      setNavFavorites: (on) => set({ navFavorites: on }),
      setHistoryCategoryId: (id) => set({ historyCategoryId: id, drillDown: null }),
      setRunwaySpending: (spending) => set({ runwaySpending: spending }),
      setRunwayMoney: (money) => set({ runwayMoney: money }),
      // Filter changes invalidate the drill context (its window/ids were
      // resolved against the previous filters)
      setFilters: (partial) =>
        set((s) => ({ filters: { ...s.filters, ...partial }, drillDown: null })),
      followToday: () => {
        const { filters, setFilters } = get()
        const { startDate, endDate } = spanToday(filters)
        // Only on a real move: setFilters closes an open drill.
        if (startDate === filters.startDate && endDate === filters.endDate) return
        setFilters({ startDate, endDate })
      },
      setDrillDown: (ctx) => set({ drillDown: ctx }),
      resetFilters: () =>
        set(({ filters: { startDate, endDate, datePreset } }) => ({
          filters: { ...defaultFilters(), startDate, endDate, datePreset },
          drillDown: null,
        })),
    }),
    {
      name: PERSIST_KEYS.reports,
      // 1: the default window became the last complete month. A stored range
      // is dates, not a preset, so without this a "This Month" stored before
      // the change would stay the running month on every visit.
      version: 1,
      // What it returns may still miss fields; `merge` below fills them.
      migrate: (persisted, version) => {
        const saved = (persisted ?? {}) as PersistedReports
        if (version < 1 && saved.filters) {
          const { startDate, endDate, datePreset } = defaultFilters()
          return { ...saved, filters: { ...saved.filters, startDate, endDate, datePreset } }
        }
        return saved
      },
      partialize: (s) => ({
        activeTab: s.activeTab,
        filters: s.filters,
        navFavorites: s.navFavorites,
        historyCategoryId: s.historyCategoryId,
        runwaySpending: s.runwaySpending,
        runwayMoney: s.runwayMoney,
        whereItWentView: s.whereItWentView,
        netWorthLeftOut: s.netWorthLeftOut,
      }),
      // A state persisted before a filter field existed arrives without it,
      // and `filters.tagIds.length` on undefined is a blank Reports page for
      // anyone who used the tab before upgrading. Filling from the defaults
      // says that once, for every field added since — cheaper and safer than
      // a version bump per field, and it cannot forget one.
      //
      // A stored tab that has since been retired opens its successor, showing
      // what the old tab showed (`RETIRED_REPORT_TABS`). Here, not in a
      // versioned `migrate`: it is idempotent, and it holds for a tab retired
      // in any later release without a version bump each time.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ReportState>
        // Saved before `datePreset` existed: the dates are all that is known,
        // so no preset is claimed for them. Nothing saved keeps the default's
        // own preset, or "Last Month" would stay this month's for good.
        const base = defaultFilters()
        const filters: ReportFilters = saved.filters
          ? { ...base, ...saved.filters, datePreset: saved.filters.datePreset ?? null }
          : base
        Object.assign(filters, spanToday(filters))
        const opened = saved.activeTab ? openedTabState(saved.activeTab, filters) : null
        return {
          ...current,
          ...saved,
          ...opened,
          // An id this build has never heard of ('debts', before it was
          // Liabilities) opens the Overview rather than a tab nothing draws.
          // The only guard: ReportsPage once kept its own copy of this check.
          activeTab: opened?.activeTab ?? 'overview',
          filters: { ...filters, ...opened?.filters },
          // A development build kept one list for every budget.
          netWorthLeftOut: Array.isArray(saved.netWorthLeftOut)
            ? {}
            : (saved.netWorthLeftOut ?? current.netWorthLeftOut),
        }
      },
    }
  )
)

const NOTHING_LEFT_OUT: string[] = []

/** The asset ids this budget's Net Worth report leaves out. */
export function useNetWorthLeftOut(budgetId: string): string[] {
  return useReportStore((s) => s.netWorthLeftOut[budgetId] ?? NOTHING_LEFT_OUT)
}

/**
 * The scope the filter bar has set, in the shape every report hook takes.
 *
 * One reader, so a chart cannot pass two of the three axes and quietly widen
 * its own report — and so a fourth axis added later reaches every chart at
 * once instead of the ones someone remembered. Memoised on the three fields,
 * because the object is part of each query's cache key and a fresh identity
 * every render would refetch on every render.
 */
export function useReportScope(): ReportScope {
  const { categoryIds, tagIds, filterId } = useReportStore((s) => s.filters)
  return useMemo(() => ({ categoryIds, tagIds, filterId }), [categoryIds, tagIds, filterId])
}

/**
 * The months a by-the-month report asks for: the shared period where it can
 * draw it, else the fallback. Never written back, like `resolveGroupBy` — the
 * choice is still in force on the reports that take it.
 */
export function useReportMonths(): number {
  const { datePreset, startDate, endDate } = useReportStore((s) => s.filters)
  const chosen = presetFor(datePreset, { start: startDate, end: endDate })
  return wholeMonths(chosen, startDate) ?? MONTHS_FALLBACK.months
}
