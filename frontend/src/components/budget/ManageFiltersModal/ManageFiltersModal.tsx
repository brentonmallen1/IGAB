import { useCallback } from 'react'
import {
  GripVertical,
  Pencil,
  Pin,
  PinOff,
  Trash2,
  Plus,
  Lock,
  ChevronUp,
  ChevronDown,
} from 'lucide-react'
import { useBudgetFilters, useDeleteBudgetFilter } from '../../../api/budgetFilters'
import {
  useUIStore,
  ALL_QUICK_FILTERS,
  QUICK_FILTER_LABELS,
  QUICK_FILTER_VARIANTS,
} from '../../../stores/uiStore'
import { useDragReorder } from '../../../hooks/useDragReorder'
import { moveItem } from '../../../utils/listOrder'
import { Dialog } from '../../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../../common/Dialog/DialogLayout'
import { Button, IconButton } from '../../ui'
import '../manageList.css'
import './ManageFiltersModal.css'

interface Props {
  budgetId: string
  onClose: () => void
}

export function ManageFiltersModal({ budgetId, onClose }: Props) {
  const { data: filters } = useBudgetFilters(budgetId)
  const deleteFilter = useDeleteBudgetFilter(budgetId)
  const openModal = useUIStore((s) => s.openModal)
  const quickFilterOrder = useUIStore((s) => s.quickFilterOrder)
  const reorderQuickFilters = useUIStore((s) => s.reorderQuickFilters)
  const pinnedQuickFilters = useUIStore((s) => s.pinnedQuickFilters)
  const toggleQuickFilterPin = useUIStore((s) => s.toggleQuickFilterPin)
  const activeFilterId = useUIStore((s) => s.activeFilterId)
  const setActiveFilter = useUIStore((s) => s.setActiveFilter)

  const moveFilter = useCallback(
    (from: number, to: number) => reorderQuickFilters([...moveItem(quickFilterOrder, from, to)]),
    [quickFilterOrder, reorderQuickFilters]
  )
  const drag = useDragReorder(quickFilterOrder.length, moveFilter)

  async function handleDeleteFilter(id: string) {
    await deleteFilter.mutateAsync(id)
    if (activeFilterId === id) setActiveFilter(null)
  }

  // openModal replaces the single modal slot, which closes this modal by
  // itself. Do NOT follow it with onClose(): that is closeModal(), and it
  // nulls the slot openModal just filled — the editor never rendered.
  function handleEditFilter(id: string) {
    openModal('filter', id)
  }

  function handleNewFilter() {
    openModal('filter')
  }

  return (
    <Dialog
      title="Manage Filters"
      onClose={onClose}
      historyKey="manage-filters"
      className="manage-filters-modal"
      width="lg"
    >
      {/* The filters the person made are what this is for; the built-in
          ones are settings — which sit on the bar, and in what order. */}
      <DialogColumns
        aside={
          <DialogSection
            title="Quick Filters"
            description="Pinned ones are buttons on the bar; the rest are under More filters."
          >
            <div className="manage-list__list">
              {quickFilterOrder.map((filter, index) => (
                <div
                  key={filter}
                  className={`manage-list__row manage-filters-modal__row--quick ${drag.overIndex === index ? 'drag-over' : ''} ${drag.dragIndex === index ? 'dragging' : ''}`}
                  draggable
                  onDragStart={() => drag.start(index)}
                  onDragOver={(e) => {
                    e.preventDefault()
                    drag.over(index)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    drag.drop(index)
                  }}
                  onDragEnd={drag.end}
                >
                  <GripVertical size={14} className="manage-filters-modal__grip" />
                  <span
                    className={`manage-filters-modal__filter-badge manage-filters-modal__filter-badge--${QUICK_FILTER_VARIANTS[filter]}`}
                  >
                    {QUICK_FILTER_LABELS[filter]}
                  </span>
                  <span
                    className="manage-filters-modal__lock"
                    style={{ display: 'inline-flex' }}
                    title="Built-in filter — cannot be edited"
                  >
                    <Lock size={12} />
                  </span>
                  <div className="manage-list__row-actions">
                    {/* Its title says where the status is now and what a click
                        does, which the name cannot; so the title is the hint. */}
                    <IconButton
                      size="sm"
                      label={`Pin ${QUICK_FILTER_LABELS[filter]} to the bar`}
                      icon={pinnedQuickFilters.includes(filter) ? <Pin /> : <PinOff />}
                      noTooltip
                      onClick={() => toggleQuickFilterPin(filter)}
                      aria-pressed={pinnedQuickFilters.includes(filter)}
                      title={
                        pinnedQuickFilters.includes(filter)
                          ? 'On the bar — click to move it under More filters'
                          : 'Under More filters — click to pin it to the bar'
                      }
                    />
                    <IconButton
                      size="sm"
                      label={`Move ${QUICK_FILTER_LABELS[filter]} up`}
                      icon={<ChevronUp />}
                      onClick={() => drag.moveBy(index, -1)}
                      disabled={index === 0}
                    />
                    <IconButton
                      size="sm"
                      label={`Move ${QUICK_FILTER_LABELS[filter]} down`}
                      icon={<ChevronDown />}
                      onClick={() => drag.moveBy(index, 1)}
                      disabled={index === quickFilterOrder.length - 1}
                    />
                  </div>
                </div>
              ))}
              {ALL_QUICK_FILTERS.filter((f) => !quickFilterOrder.includes(f)).length > 0 && (
                <p className="manage-filters-modal__note">
                  Some filters are hidden because no categories match them.
                </p>
              )}
            </div>
          </DialogSection>
        }
      >
        <DialogSection
          title="Saved Filters"
          actions={
            <Button variant="ghost" size="sm" onClick={handleNewFilter}>
              <Plus aria-hidden />
              New Filter
            </Button>
          }
        >
          {!filters || filters.length === 0 ? (
            <p className="manage-list__empty">
              No custom filters yet. Create one to filter categories by a saved set.
            </p>
          ) : (
            <div className="manage-list__list">
              {filters.map((saved) => (
                <div key={saved.id} className="manage-list__row">
                  <span className="manage-list__name">{saved.name}</span>
                  <div className="manage-list__row-actions">
                    <IconButton
                      size="sm"
                      label={`Edit filter ${saved.name}`}
                      icon={<Pencil />}
                      onClick={() => handleEditFilter(saved.id)}
                    />
                    <IconButton
                      size="sm"
                      variant="remove"
                      label={`Delete filter ${saved.name}`}
                      icon={<Trash2 />}
                      onClick={() => handleDeleteFilter(saved.id)}
                      disabled={deleteFilter.isPending}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogSection>
      </DialogColumns>
    </Dialog>
  )
}
