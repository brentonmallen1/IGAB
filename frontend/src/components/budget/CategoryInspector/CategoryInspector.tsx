import { useState } from 'react'
import { Archive, ArchiveRestore, ChevronRight, Trash2, X } from 'lucide-react'
import { useUIStore } from '../../../stores/uiStore'
import { useAppStore } from '../../../stores/appStore'
import { useBudgetMonth } from '../../../api/budgets'
import {
  useArchiveCategories,
  useCategories,
  useUnarchiveCategories,
} from '../../../api/categories'
import { confirmAsync } from '../../../stores/confirmStore'
import { useDeleteCategoryFlow } from '../DeleteCategoryModal/useDeleteCategoryFlow'
import { addMonths, formatMonth } from '../../../utils/dates'
import { AvailableBreakdown } from './AvailableBreakdown'
import { TargetSection } from './TargetSection'
import { AutoAssignSection } from './AutoAssignSection'
import { CategoryNotesSection } from './CategoryNotesSection'
import { CategorySubtitleSection } from './CategorySubtitleSection'
import { TagsSection } from './TagsSection'
import { HistorySection } from './HistorySection'
import { OverspentLastMonthSection } from './OverspentLastMonthSection'
import { overspentLastMonthByCategory } from '../budgetTotals'
import { ClassificationSection } from './ClassificationSection'
import { MonthSummary } from './MonthSummary'
import { Button, IconButton, PanelTabs } from '../../ui'
import './CategoryInspector.css'
import { keepsSelection } from '../../../utils/keepsSelection'

type InspectorTab = 'plan' | 'notes' | 'history'

interface Props {
  budgetId: string
  /** Skip the collapsed-strip state (used when rendered inside the mobile sheet) */
  forceOpen?: boolean
}

export function CategoryInspector({ budgetId, forceOpen = false }: Props) {
  const month = useAppStore((s) => s.selectedMonth)
  const selectedCategoryIds = useUIStore((s) => s.selectedCategoryIds)
  const categoryInspectorOpen = useUIStore((s) => s.categoryInspectorOpen)
  const setCategoryInspectorOpen = useUIStore((s) => s.setCategoryInspectorOpen)
  const clearCategorySelection = useUIStore((s) => s.clearCategorySelection)
  const openModal = useUIStore((s) => s.openModal)
  // Kept while the panel is open, so going down a list of envelopes on Notes
  // stays on Notes.
  const [tab, setTab] = useState<InspectorTab>('plan')

  const { data: budgetMonth } = useBudgetMonth(budgetId, month)
  const { data: prevBudgetMonth } = useBudgetMonth(budgetId, addMonths(month, -1))
  const { data: categories } = useCategories(budgetId)
  const archiveCategories = useArchiveCategories(budgetId)
  const unarchiveCategories = useUnarchiveCategories(budgetId)
  const { requestDelete, modal: deleteModal } = useDeleteCategoryFlow(
    budgetId,
    clearCategorySelection
  )

  const selectedIds = Array.from(selectedCategoryIds)
  const count = selectedIds.length

  const selectedCategories = categories?.filter((c) => selectedCategoryIds.has(c.id)) ?? []

  const selectedBalances =
    budgetMonth?.category_balances.filter((b) => selectedCategoryIds.has(b.category_id)) ?? []
  const prevBalances = prevBudgetMonth?.category_balances.filter((b) =>
    selectedCategoryIds.has(b.category_id)
  )

  const isSingle = count === 1
  const singleCategory = isSingle ? selectedCategories[0] : null

  // The server refuses to archive or delete these; the buttons are not offered.
  const hasProtected = selectedCategories.some((c) => c.is_protected)

  const allArchived =
    count > 0 &&
    selectedCategories.length === count &&
    selectedCategories.every((c) => c.is_archived)

  async function handleArchiveSelected() {
    // Routed through the archive endpoint rather than flipping the flag: it
    // refuses while an envelope still holds money, because archived envelopes
    // are off the budget entirely and anything left in one is unreachable.
    // The server's refusal names which envelope and what to do, and the
    // mutation surfaces that sentence rather than a generic failure.
    if (!allArchived && count > 1) {
      const ok = await confirmAsync({
        title: `Archive ${count} categories?`,
        message:
          'They leave the budget but keep their history — their spending still counts in reports. Restore them any time from See archived.',
        confirmLabel: 'Archive',
      })
      if (!ok) return
    }
    const run = allArchived ? unarchiveCategories : archiveCategories
    await run.mutateAsync({ ids: selectedIds, month })
    clearCategorySelection()
  }

  function handleDeleteSelected() {
    requestDelete({
      kind: 'categories',
      ids: selectedIds,
      name: isSingle ? (singleCategory?.name ?? 'category') : `${count} categories`,
    })
  }

  const headerTitle =
    count === 0
      ? formatMonth(month)
      : isSingle
        ? (singleCategory?.name ?? 'Category')
        : `${count} categories selected`

  const overspentLast = singleCategory
    ? overspentLastMonthByCategory(budgetMonth?.overspent_last_month).get(singleCategory.id)
    : undefined

  const planSections = (
    <>
      <AvailableBreakdown
        balances={selectedBalances}
        prevBalances={prevBalances}
        onOpenActivity={
          singleCategory ? () => openModal('category-activity', singleCategory.id) : undefined
        }
      />
      {singleCategory && overspentLast !== undefined && (
        <OverspentLastMonthSection
          categoryId={singleCategory.id}
          budgetId={budgetId}
          month={month}
          amount={overspentLast}
        />
      )}
      {singleCategory ? (
        // Keyed: an edit left open on one envelope would save onto the next.
        <TargetSection key={singleCategory.id} categoryId={singleCategory.id} />
      ) : (
        <div className="inspector-section">
          <div className="inspector-section__title">Target</div>
          <p className="inspector-multi-notice">Multiple categories selected</p>
        </div>
      )}
      <AutoAssignSection categoryIds={selectedIds} budgetId={budgetId} />
    </>
  )

  return (
    <div
      {...keepsSelection}
      className={`category-inspector ${categoryInspectorOpen || forceOpen ? '' : 'category-inspector--collapsed'}`}
    >
      {!categoryInspectorOpen && !forceOpen ? (
        // The folded panel itself, a 28px strip the height of the page: the
        // whole of it opens the panel.
        <button
          className="category-inspector__expand-btn"
          data-raw-control="row"
          onClick={() => setCategoryInspectorOpen(true)}
          title="Open inspector"
          aria-label="Open category inspector"
        >
          <ChevronRight size={14} />
        </button>
      ) : (
        <>
          {/* Inside the mobile sheet the BottomSheet owns title + dismissal —
              a second header with its own X would leave the sheet's history
              entry dangling (clearCategorySelection alone collapses the sheet
              without unwinding useHistoryDismissable). */}
          {!forceOpen && (
            <div className="category-inspector__header">
              <IconButton
                size="sm"
                className="category-inspector__collapse-btn"
                onClick={() => setCategoryInspectorOpen(false)}
                label="Collapse category inspector"
                icon={<ChevronRight />}
              />
              <span className="category-inspector__title" title={headerTitle}>
                {headerTitle}
              </span>
              {count > 0 && (
                <IconButton
                  size="sm"
                  onClick={clearCategorySelection}
                  label="Clear category selection"
                  icon={<X />}
                />
              )}
            </div>
          )}

          <div className="category-inspector__body">
            {count === 0 ? (
              <MonthSummary budgetId={budgetId} categories={categories ?? []} />
            ) : (
              <>
                {singleCategory ? (
                  // One thing at a time, so nothing waits below the fold
                  // unannounced: Notes, Tags and History used to follow
                  // Auto-assign in one long column.
                  <PanelTabs
                    label="Category details"
                    flush
                    value={tab}
                    onValueChange={setTab}
                    tabs={[
                      { value: 'plan', label: 'Plan', content: planSections },
                      {
                        value: 'notes',
                        label: singleCategory.note ? 'Notes (1)' : 'Notes',
                        content: (
                          <>
                            <CategorySubtitleSection
                              category={singleCategory}
                              budgetId={budgetId}
                            />
                            <CategoryNotesSection category={singleCategory} budgetId={budgetId} />
                            <TagsSection category={singleCategory} budgetId={budgetId} />
                            <ClassificationSection categoryId={singleCategory.id} />
                          </>
                        ),
                      },
                      {
                        value: 'history',
                        label: 'History',
                        content: (
                          <HistorySection categoryId={singleCategory.id} budgetId={budgetId} />
                        ),
                      },
                    ]}
                  />
                ) : (
                  planSections
                )}

                {/* Mobile sheet gets these from CategoryMobileActions instead */}
                {!forceOpen && hasProtected && (
                  <p className="category-inspector__kept">
                    {isSingle
                      ? `${singleCategory?.name} is kept by the app: it can't be renamed, archived or deleted.`
                      : "A selected category is kept by the app and can't be archived or deleted. Deselect it to manage the rest."}
                  </p>
                )}
                {!forceOpen && !hasProtected && (
                  <div className="category-inspector__manage">
                    <Button
                      className="category-inspector__manage-btn"
                      onClick={handleArchiveSelected}
                    >
                      {allArchived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                      {allArchived ? 'Restore' : 'Archive'}
                    </Button>
                    <Button
                      variant="danger"
                      className="category-inspector__manage-btn"
                      onClick={handleDeleteSelected}
                    >
                      <Trash2 aria-hidden />
                      Delete
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
      {deleteModal}
    </div>
  )
}
