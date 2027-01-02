import { useCallback, useMemo, useRef, useState } from 'react'
import { Archive, ChevronsDownUp, ChevronsUpDown, Plus, Search } from 'lucide-react'
import { useAppStore } from '../../../stores/appStore'
import { QUICK_FILTER_LABELS, useUIStore } from '../../../stores/uiStore'
import { useBudgetMonth } from '../../../api/budgets'
import {
  useCategories,
  useCategoryGroups,
  useCreateCategoryGroup,
  useReorderCategoryGroups,
} from '../../../api/categories'
import { useBudgetFilters } from '../../../api/budgetFilters'
import { useBudgetViews } from '../../../api/budgetViews'
import { groupByView, visibleCategoryIds } from './viewGrouping'
import {
  budgetPageRowIds,
  drawnCardSectionEnvelope,
  renderableCategories,
  renderableCategoryIds,
  renderableGroups,
  drawnGroups,
} from '../budgetGroups'
import { canReorderCategories, canReorderGroups } from '../reorderAvailability'
import { quickFilterCounts, quickFilterMatches } from '../budgetFilterMenu'
import { overspentLastMonthByCategory } from '../budgetTotals'
import { parseBudgetSearch, isBudgetSearchActive, matchesBudgetSearch } from '../budgetSearch'
import { CreditCardsSection } from '../CreditCardsSection/CreditCardsSection'
import { useFormatters } from '../../../hooks/useFormatters'
import { useDragReorder } from '../../../hooks/useDragReorder'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useMeasuredSize } from '../../../hooks/useMeasuredSize'
import { moveItem } from '../../../utils/listOrder'
import { CategoryGroupRow } from '../CategoryGroupRow/CategoryGroupRow'
import { CategoryDragProvider } from '../CategoryDrag/CategoryDragContext'
import { BudgetFilterBar } from '../BudgetFilterBar/BudgetFilterBar'
import { CategorySearch } from '../CategorySearch/CategorySearch'
import { ArchivedCategoriesModal } from '../ArchivedCategoriesModal/ArchivedCategoriesModal'
import { useDeleteCategoryFlow } from '../DeleteCategoryModal/useDeleteCategoryFlow'
import type { Category, CategoryGroup } from '../../../types'
import { balancesByCategory } from '../../../utils/categoryBalances'
import { Button, IconButton, Input } from '../../ui'
import '../budgetGrid.css'
import './BudgetTable.css'

export function BudgetTable() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const month = useAppStore((s) => s.selectedMonth)

  const collapsedGroups = useUIStore((s) => s.collapsedGroups)
  const collapseAll = useUIStore((s) => s.collapseAll)
  const expandAll = useUIStore((s) => s.expandAll)
  const activeFilterId = useUIStore((s) => s.activeFilterId)
  const activeViewId = useUIStore((s) => s.activeViewId)
  const activeQuickFilter = useUIStore((s) => s.activeQuickFilter)
  const setActiveQuickFilter = useUIStore((s) => s.setActiveQuickFilter)
  const categorySearch = useUIStore((s) => s.categorySearch)
  const { formatMonth } = useFormatters()

  const [archivedOpen, setArchivedOpen] = useState(false)
  // A phone's search lives in this header row, behind a magnifier: open, the
  // row is the field. Closing keeps the query — the strip above says it is on.
  const isMobile = useIsMobile()
  const [searchOpen, setSearchOpen] = useState(false)
  // The archived listing's Delete hands straight to the delete flow, so the
  // app has one delete dialog rather than a second that could disagree with
  // it about what a delete does.
  const { requestDelete, modal: deleteModal } = useDeleteCategoryFlow(budgetId ?? '')
  // The filter bar and the column header are both sticky at the top of the
  // grid's scroll container, so the header has to start where the bar ends —
  // and the bar wraps, so that offset is measured, never assumed.
  const [filterBarRef, { height: filterBarHeight }] = useMeasuredSize<HTMLDivElement>()

  const [isAddingGroup, setIsAddingGroup] = useState(false)
  const [newGroupName, setNewGroupName] = useState('')
  const addGroupRef = useRef<HTMLInputElement>(null)

  const { data: allGroups, isLoading: groupsLoading } = useCategoryGroups(budgetId)
  // The budget's envelope groups: the system (Income) group is not drawn.
  const groups = useMemo(() => (allGroups ? renderableGroups(allGroups) : allGroups), [allGroups])
  const { data: categories, isLoading: catsLoading } = useCategories(budgetId)
  const { data: budgetMonth, isLoading: monthLoading } = useBudgetMonth(budgetId, month)
  const { data: filters } = useBudgetFilters(budgetId)
  const { data: views } = useBudgetViews(budgetId)
  const createGroup = useCreateCategoryGroup(budgetId ?? '')
  const { mutate: reorderGroups } = useReorderCategoryGroups(budgetId ?? '')
  // A group holding nothing but card envelopes is never drawn — its rows all
  // belong to the cards section — and the server's reorder rule lets it be
  // omitted for exactly that reason (`is_card_only`).
  const ownDrawn = useMemo(() => drawnGroups(groups), [groups])
  // The ids dragging indexes into, and the order it writes back. These must be
  // the groups the grid DRAWS: built from `groups` they included a card-only
  // group that renders nowhere, so with "Show hidden" on, position i in the
  // rendered list addressed a different group here and every drag moved the
  // wrong one — silently reordering the hidden card group among them.
  const groupIds = useMemo(() => ownDrawn?.map((g) => g.id) ?? [], [ownDrawn])
  const moveGroup = useCallback(
    (from: number, to: number) => reorderGroups([...moveItem(groupIds, from, to)]),
    [groupIds, reorderGroups]
  )
  const groupDrag = useDragReorder(groupIds.length, moveGroup)

  if (!budgetId) {
    return (
      <div className="budget-table__empty">
        <p>No budget selected. Create or select a budget to get started.</p>
      </div>
    )
  }

  // Not the month: a month change would take the filter bar down with the
  // rows, and the bar clears the search as it goes. Only the rows wait for it.
  if (groupsLoading || catsLoading) {
    return <div className="budget-table__loading">Loading...</div>
  }

  const balanceMap = balancesByCategory(budgetMonth)
  const lastMonth = overspentLastMonthByCategory(budgetMonth?.overspent_last_month)

  const activeFilter = filters?.find((f) => f.id === activeFilterId) ?? null
  // The served union of named categories and tag members — never re-derived here.
  const filterCategoryIds = activeFilter ? new Set(activeFilter.category_ids_effective) : null

  const groupNameById = new Map((groups ?? []).map((g) => [g.id, g.name]))
  const search = parseBudgetSearch(categorySearch)

  function categoryMatchesFilter(catId: string): boolean {
    if (filterCategoryIds) return filterCategoryIds.has(catId)
    if (!activeQuickFilter) return true
    // The bar's count and the rows it filters ask the same function, so
    // they cannot disagree.
    return quickFilterMatches(activeQuickFilter, balanceMap.get(catId))
  }

  // What the box means — names, group names and `tag:` — lives in
  // `budgetSearch`, so the palette's `filter:` route and this one cannot come
  // to different conclusions about the same string. Stacks with the active
  // view / quick filter.
  function categoryMatchesSearch(cat: Category) {
    return matchesBudgetSearch(cat, search, groupNameById.get(cat.category_group_id) ?? '')
  }

  // A view replaces how categories are grouped; a filter still decides which
  // of them show. The two are independent axes and both can be active.
  const activeView = views?.find((v) => v.id === activeViewId) ?? null

  const matching = renderableCategories(categories ?? []).filter(
    (cat) => categoryMatchesFilter(cat.id) && categoryMatchesSearch(cat)
  )

  const arranged = activeView ? groupByView(activeView, matching, budgetId) : null

  const catsByGroup = new Map<string, typeof categories>()
  if (arranged) {
    arranged.byGroup.forEach((list, groupId) => catsByGroup.set(groupId, list))
  } else {
    matching.forEach((cat) => {
      if (!catsByGroup.has(cat.category_group_id)) catsByGroup.set(cat.category_group_id, [])
      catsByGroup.get(cat.category_group_id)!.push(cat)
    })
  }

  // Chip counts must describe the rows the grid will actually render. A view
  // drops hidden placements, and with hide_unassigned drops every unplaced
  // category — counting from the unfiltered balances made "Overspent 5" open
  // a list of 2 with nothing to explain the gap.
  const viewVisibleIds = activeView
    ? visibleCategoryIds(activeView, categories ?? [], budgetId)
    : null
  // A chip's count and the rows clicking it produces must be the same set.
  // These spanned every balance the month returned — including system and
  // hidden categories the table never renders — so the chip promised rows it
  // could not show.
  //
  // Interest & fees is one of those rows: drawn in the Credit cards section
  // rather than the grid, but an envelope all the same — red, it is in the
  // served overspent total and in Cover Overspent, so the chip counts it too.
  const sectionEnvelope = drawnCardSectionEnvelope(
    categories ?? [],
    budgetMonth?.cards?.length ?? 0
  )
  const pageRowIds = budgetPageRowIds({
    gridIds: renderableCategoryIds(groups ?? [], categories ?? []),
    viewIds: viewVisibleIds,
    sectionIds: [
      ...(budgetMonth?.cards ?? []).flatMap((c) => (c.category_id ? [c.category_id] : [])),
      ...(sectionEnvelope ? [sectionEnvelope.id] : []),
    ],
  })
  const chipBalances = (budgetMonth?.category_balances ?? []).filter((b) =>
    pageRowIds.has(b.category_id)
  )

  const searching = isBudgetSearchActive(search)
  const isFiltered = filterCategoryIds != null || activeQuickFilter != null || searching
  // The same predicates the grid's rows are held to, so a Credit cards row
  // (a card line, or Interest & fees) and a grid row cannot answer the same
  // filter differently. A card line answers by its envelope — which is what
  // lets a filter name a card.
  const categoryById = new Map((categories ?? []).map((c) => [c.id, c]))
  const sectionRowMatch = isFiltered
    ? (categoryId: string) => {
        const cat = categoryById.get(categoryId)
        return cat !== undefined && categoryMatchesFilter(categoryId) && categoryMatchesSearch(cat)
      }
    : null
  // "Credit Card Payments" never renders as a bare header, even with hidden
  // groups shown. The server decides it (`is_card_only`) and the server's
  // reorder rule reads the same expression, so the grid and the write cannot
  // disagree about it. A view arranges its own groups; dragging is off there.
  const drawn = arranged ? drawnGroups(arranged.groups) : ownDrawn
  const visibleGroups =
    isFiltered || activeView
      ? drawn?.filter((g) => (catsByGroup.get(g.id)?.length ?? 0) > 0)
      : drawn

  const allGroupIds = visibleGroups?.map((g) => g.id) ?? []

  const pendingCount = quickFilterCounts(chipBalances).pending
  // A card's line can be the one match, and it is not in the grid's groups.
  // Only of a month that came in: one that failed to load has no rows either.
  const nothingMatches =
    budgetMonth !== undefined &&
    sectionRowMatch !== null &&
    visibleGroups?.length === 0 &&
    !chipBalances.some((b) => sectionRowMatch(b.category_id))

  // Whether dragging is offered, and the reason when it is not, both come from
  // `reorderAvailability` — the same module the filter bar explains itself
  // with, so the grid and the explanation cannot tell different stories.
  //
  // The one condition that stays here is content, not identity: every group the
  // grid draws must be on screen. This asked `visibleGroups === groups`, an
  // ARRAY IDENTITY check that held only while nothing was dropped — so the
  // moment a card-only group reached the client the handles vanished with
  // nothing to explain it.
  const reorderState = {
    savedFilterActive: activeFilterId != null,
    quickFilterActive: activeQuickFilter != null,
    search: categorySearch,
    viewActive: activeView != null,
  }
  const allDrawnOnScreen = visibleGroups?.length === drawn?.length
  const groupsReorderable =
    canReorderGroups(reorderState, visibleGroups?.length ?? 0) && allDrawnOnScreen
  const categoriesReorderable = canReorderCategories(reorderState)

  const allCollapsed = allGroupIds.length > 0 && allGroupIds.every((id) => collapsedGroups.has(id))

  function startAddGroup() {
    setNewGroupName('')
    setIsAddingGroup(true)
    setTimeout(() => addGroupRef.current?.focus(), 0)
  }

  function commitAddGroup() {
    const name = newGroupName.trim()
    if (name) createGroup.mutate({ name })
    setIsAddingGroup(false)
    setNewGroupName('')
  }

  function handleAddGroupKey(e: React.KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault()
      commitAddGroup()
    }
    if (e.key === 'Escape') {
      setIsAddingGroup(false)
      setNewGroupName('')
    }
  }

  return (
    <div
      className="budget-table"
      style={{ '--budget-filter-bar-h': `${filterBarHeight}px` } as React.CSSProperties}
    >
      <BudgetFilterBar
        budgetId={budgetId}
        month={month}
        categoryBalances={chipBalances}
        barRef={filterBarRef}
        searchOpen={isMobile && searchOpen}
      />
      {/* Above the category headers so the cards read as part of the month,
          not an afterthought below the fold; folds shut and stays folded. */}
      {!monthLoading && (
        <CreditCardsSection budgetId={budgetId} month={month} rowMatch={sectionRowMatch} />
      )}
      <div className="budget-table__header budget-grid">
        {/* The master fold sits in the CHEVRON column, directly above every
            group's own chevron, so it reads as their master control. It
            lived mid-header in the actions cluster, pushed to the far right
            by a margin — three buttons deep and nowhere near the things it
            folds, where nobody found it.

            It then spent a while one column to the RIGHT of the chevrons,
            over the hover-checkbox column, because an empty <span> held
            column 1 and auto-flow did the rest. It says which column it is
            in now; the checkbox column is simply left empty. */}
        {/* A 20px mark in the 20px chevron column, above every group's own
            fold mark: a control-sized button would break the column. */}
        <button
          className="budget-table__master-toggle budget-grid__rail"
          data-raw-control="mark"
          onClick={() => (allCollapsed ? expandAll(allGroupIds) : collapseAll(allGroupIds))}
          disabled={allGroupIds.length === 0}
          aria-label={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
          title={allCollapsed ? 'Expand all groups' : 'Collapse all groups'}
        >
          {allCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
        </button>
        <div className="budget-table__col budget-table__col--name budget-grid__name">
          {isMobile && searchOpen ? (
            <>
              <CategorySearch
                className="budget-table__search"
                autoFocus
                onEscape={() => setSearchOpen(false)}
              />
              <Button variant="ghost" onClick={() => setSearchOpen(false)}>
                Done
              </Button>
            </>
          ) : (
            <>
              Category
              {isMobile && (
                // With a query on and the field shut, the tinted box says so.
                <IconButton
                  variant={categorySearch ? 'secondary' : 'ghost'}
                  onClick={() => setSearchOpen(true)}
                  label={categorySearch ? 'Find a category, a search is on' : 'Find a category'}
                  noTooltip
                  icon={<Search aria-hidden="true" />}
                />
              )}
              <div className="budget-table__header-actions">
                {/* Add Group creates a group in the budget's own arrangement. With
                    a view active that is not what the user is looking at, so it is
                    hidden rather than quietly editing the thing behind the view. */}
                {activeView ? null : isAddingGroup ? (
                  <Input
                    ref={addGroupRef}
                    size="sm"
                    className="budget-table__add-group-input"
                    aria-label="New group name"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    onBlur={commitAddGroup}
                    onKeyDown={handleAddGroupKey}
                    placeholder="Group name…"
                  />
                ) : (
                  <Button variant="ghost" size="sm" onClick={startAddGroup} title="Add group">
                    <Plus aria-hidden /> Add Group
                  </Button>
                )}
                {/* Archived envelopes are not in the grid at all — greyed,
                    unusable rows mixed into the live budget were the worst of
                    both states. They get their own room instead. */}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setArchivedOpen(true)}
                  title="Archived envelopes: their history, and anything left in them"
                >
                  <Archive aria-hidden /> See archived
                </Button>
              </div>
            </>
          )}
        </div>
        <div className="budget-table__col budget-table__col--money budget-grid__assigned">
          Assigned
        </div>
        <div className="budget-table__col budget-table__col--money budget-grid__activity">
          Activity
        </div>
        <div className="budget-table__col budget-table__col--money budget-grid__available">
          Available
        </div>
      </div>

      {/* One drag state for the whole body: a category dragged out of one
          group has to be recognisable when it lands in another. */}
      <CategoryDragProvider budgetId={budgetId ?? ''}>
        <div className="budget-table__body">
          {monthLoading && <div className="budget-table__loading">Loading...</div>}
          {nothingMatches && (
            <div className="budget-table__empty">
              {/* With a search on, the search may be what ruled everything out. */}
              {activeQuickFilter && !searching
                ? `Nothing is ${QUICK_FILTER_LABELS[activeQuickFilter].toLowerCase()} in ${formatMonth(month)}.`
                : 'No categories match.'}
              {/* Before its funding day an unmet target is pending, not
                  underfunded, so a month ahead always answers Underfunded
                  with nothing. */}
              {activeQuickFilter === 'underfunded' && !searching && pendingCount > 0 && (
                <Button size="sm" onClick={() => setActiveQuickFilter('pending')}>
                  Show {pendingCount} pending
                </Button>
              )}
            </div>
          )}
          {(monthLoading ? [] : visibleGroups)?.map((group: CategoryGroup, index: number) => (
            <CategoryGroupRow
              key={group.id}
              group={group}
              categories={catsByGroup.get(group.id) ?? []}
              balanceMap={balanceMap}
              overspentLastMonth={lastMonth}
              budgetId={budgetId}
              month={month}
              readOnlyGroup={activeView != null}
              index={index}
              reorder={groupsReorderable ? groupDrag : undefined}
              canReorderCategories={categoriesReorderable}
              onShowArchived={() => setArchivedOpen(true)}
            />
          ))}
        </div>
      </CategoryDragProvider>
      {archivedOpen && budgetId && (
        <ArchivedCategoriesModal
          budgetId={budgetId}
          month={month}
          onClose={() => setArchivedOpen(false)}
          onDelete={(target) => {
            setArchivedOpen(false)
            void requestDelete(target)
          }}
        />
      )}
      {deleteModal}
    </div>
  )
}
