import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Plus, X } from 'lucide-react'
import { useCategories, useCategoryGroups } from '../../../api/categories'
import { renderableCategories, renderableGroups } from '../budgetGroups'
import {
  useBudgetViews,
  useCreateBudgetView,
  useDeleteBudgetView,
  useUpdateBudgetView,
} from '../../../api/budgetViews'
import { apiErrorMessage } from '../../../api/client'
import { useUIStore } from '../../../stores/uiStore'
import { confirmAsync } from '../../../stores/confirmStore'
import { Dialog } from '../../common/Dialog/Dialog'
import { DialogColumns, DialogSection } from '../../common/Dialog/DialogLayout'
import { useDragReorder } from '../../../hooks/useDragReorder'
import { moveItem } from '../../../utils/listOrder'
import './BudgetViewModal.css'
import { Button, Checkbox, CheckboxField, Field, IconButton, Input, Select } from '../../ui'

/** The form scrolls; its submit button is in the pinned footer, joined by id. */
const FORM_ID = 'view-editor-form'

interface Props {
  budgetId: string
  viewId: string | null
  onClose: () => void
}

/** Where a category sits while the user is editing. `group` is a group NAME,
 *  not an id: groups are created and renamed in the same dialog, so names are
 *  the only stable handle until the save round-trips. */
type Assignment = Record<string, { group: string | null; hidden: boolean }>

export function BudgetViewModal({ budgetId, viewId, onClose }: Props) {
  const { data: views } = useBudgetViews(budgetId)
  // The form's state initializers read the view being edited exactly once, at
  // mount. Mounting before the list has loaded would initialise an empty
  // editor over a real view — and saving that would wipe it.
  if (viewId && !views) return null
  // Keyed so re-pointing the same mounted modal at a different view re-runs
  // the state initializers instead of editing view A's form over view B.
  return (
    <ViewEditor
      key={viewId ?? 'new'}
      budgetId={budgetId}
      viewId={viewId}
      views={views}
      onClose={onClose}
    />
  )
}

function ViewEditor({
  budgetId,
  viewId,
  views,
  onClose,
}: Props & { views: ReturnType<typeof useBudgetViews>['data'] }) {
  const { data: allGroups = [] } = useCategoryGroups(budgetId, true)
  const { data: allCategories = [] } = useCategories(budgetId, true)
  // A view rearranges the grid's rows, and a card's envelope is
  // not one — placing it in a group would promise a row the grid will never
  // draw. Hidden categories stay: a view may legitimately place one. A
  // system (Income) group's category is not a grid row either — after a
  // YNAB import it holds "Inflow", which this offered to place.
  const groups = useMemo(() => renderableGroups(allGroups), [allGroups])
  const groupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups])
  const categories = useMemo(
    () => renderableCategories(allCategories).filter((c) => groupIds.has(c.category_group_id)),
    [allCategories, groupIds]
  )
  const createView = useCreateBudgetView(budgetId)
  const updateView = useUpdateBudgetView(budgetId)
  const deleteView = useDeleteBudgetView(budgetId)
  const setActiveView = useUIStore((s) => s.setActiveView)
  const activeViewId = useUIStore((s) => s.activeViewId)

  const existing = views?.find((v) => v.id === viewId) ?? null
  const isEdit = !!existing

  const [name, setName] = useState(existing?.name ?? '')
  const [groupNames, setGroupNames] = useState<string[]>(
    () => existing?.groups.map((g) => g.name) ?? []
  )
  const [newGroup, setNewGroup] = useState('')
  // A view's group order is its array order (the server assigns sort_order
  // from position), so reordering here needs no extra persistence — only a
  // way to say it.
  const moveGroup = useCallback(
    (from: number, to: number) => setGroupNames((current) => [...moveItem(current, from, to)]),
    []
  )
  const drag = useDragReorder(groupNames.length, moveGroup)
  const [hideUnassigned, setHideUnassigned] = useState(existing?.hide_unassigned ?? false)
  const [assignment, setAssignment] = useState<Assignment>(() => {
    if (!existing) return {}
    const nameById = new Map(existing.groups.map((g) => [g.id, g.name]))
    return Object.fromEntries(
      existing.placements.map((p) => [
        p.category_id,
        { group: p.group_id ? (nameById.get(p.group_id) ?? null) : null, hidden: p.is_hidden },
      ])
    )
  })
  const [error, setError] = useState<string | null>(null)

  const nameRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    nameRef.current?.focus()
  }, [])

  const groupNameById = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups])

  // With no groups every category is unassigned; hiding them all would save a
  // view that renders an empty budget page. The toggle is disabled then, and
  // this effective value is what the rows preview and the save send.
  const effectiveHideUnassigned = hideUnassigned && groupNames.length > 0

  function addGroup() {
    const trimmed = newGroup.trim()
    if (!trimmed || groupNames.includes(trimmed)) return
    setGroupNames((g) => [...g, trimmed])
    setNewGroup('')
  }

  /** Returns whether the rename was accepted, so the caller can put the
   *  uncontrolled input back in step when it was not. */
  function renameGroup(from: string, to: string): boolean {
    const trimmed = to.trim()
    if (!trimmed) return false
    if (trimmed === from) return true
    // Refuse a name that already exists rather than silently merging two
    // groups — the server matches groups by name, so a collision would fold
    // one into the other on save.
    if (groupNames.includes(trimmed)) return false
    setGroupNames((g) => g.map((n) => (n === from ? trimmed : n)))
    setAssignment((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, a]) =>
          a.group === from ? [id, { ...a, group: trimmed }] : [id, a]
        )
      )
    )
    return true
  }

  function removeGroup(target: string) {
    setGroupNames((g) => g.filter((n) => n !== target))
    // Categories in a removed group fall back to Unassigned rather than out of
    // the view — the same thing the server does when a group is deleted.
    setAssignment((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, a]) =>
          a.group === target ? [id, { ...a, group: null }] : [id, a]
        )
      )
    )
  }

  function assign(categoryId: string, group: string | null) {
    setAssignment((prev) => ({
      ...prev,
      [categoryId]: { group, hidden: prev[categoryId]?.hidden ?? false },
    }))
  }

  function toggleHidden(categoryId: string) {
    setAssignment((prev) => ({
      ...prev,
      [categoryId]: {
        group: prev[categoryId]?.group ?? null,
        hidden: !prev[categoryId]?.hidden,
      },
    }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return setError('Give this view a name')
    setError(null)

    try {
      // Everything in ONE request — placements name their group, so the
      // client never needs ids for groups it is creating in the same breath.
      // Create used to POST the name then PATCH the rest; when the PATCH
      // failed, the committed zero-group view stayed behind.
      const placements = Object.entries(assignment)
        .filter(([, a]) => a.group !== null || a.hidden)
        .map(([category_id, a], i) => ({
          category_id,
          group_name: a.group,
          sort_order: i,
          is_hidden: a.hidden,
        }))

      let id: string
      if (isEdit) {
        id = existing!.id
        await updateView.mutateAsync({
          id,
          name: trimmed,
          hide_unassigned: effectiveHideUnassigned,
          groups: groupNames,
          placements,
        })
      } else {
        id = (
          await createView.mutateAsync({
            name: trimmed,
            hide_unassigned: effectiveHideUnassigned,
            groups: groupNames,
            placements,
          })
        ).id
        setActiveView(id)
      }
      onClose()
    } catch (err: unknown) {
      setError(apiErrorMessage(err, 'Could not save this view'))
    }
  }

  async function handleDelete() {
    if (!existing) return
    const ok = await confirmAsync({
      title: `Delete the view “${existing.name}”?`,
      message: 'Your budget’s own groups and categories are not affected.',
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    try {
      await deleteView.mutateAsync(existing.id)
      if (activeViewId === existing.id) setActiveView(null)
      onClose()
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not delete this view'))
    }
  }

  const isPending = createView.isPending || updateView.isPending

  return (
    <Dialog
      title={isEdit ? 'Edit View' : 'New View'}
      onClose={onClose}
      historyKey="budget-view"
      className="view-editor"
      width="lg"
      footer={
        <div className="dialog-actions">
          {isEdit && (
            <Button
              variant="danger"
              onClick={handleDelete}
              disabled={isPending || deleteView.isPending}
            >
              Delete
            </Button>
          )}
          {error && (
            <span className="dialog-form__error" role="alert">
              {error}
            </span>
          )}
          <div className="dialog-actions__end">
            <Button onClick={onClose} disabled={isPending}>
              Cancel
            </Button>
            {/* The footer is pinned outside the form; `form=` joins them. */}
            <Button busy={isPending} type="submit" form={FORM_ID} variant="primary">
              {isEdit ? 'Save' : 'Create'}
            </Button>
          </div>
        </div>
      }
    >
      <form id={FORM_ID} className="dialog-form" onSubmit={handleSubmit}>
        <p className="dialog-form__hint">
          A view is a different way to arrange the same categories — group them by need and want, or
          however you think. It doesn’t change your budget’s own groups, so you can switch back any
          time. Anything you don’t place shows under <strong>Unassigned</strong>.
        </p>

        {/* What the person reads down is where each category goes; the
            groups it can go to, and what happens to the rest, are the view's
            settings beside it. */}
        <DialogColumns
          aside={
            <>
              <DialogSection
                title="Groups in this view"
                description={
                  groupNames.length > 1 ? 'Drag or use the arrows to reorder.' : undefined
                }
              >
                <div className="view-editor__groups">
                  {groupNames.map((g, index) => (
                    <span
                      key={g}
                      className={
                        'view-editor__chip' +
                        (drag.overIndex === index && drag.dragIndex !== index
                          ? ' view-editor__chip--drag-over'
                          : '')
                      }
                      draggable
                      onDragStart={() => drag.start(index)}
                      onDragEnd={drag.end}
                      onDragOver={(e) => {
                        e.preventDefault()
                        drag.over(index)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        drag.drop(index)
                      }}
                    >
                      {/* Editable in place: a group name is the whole label the user
                        reads on the budget page, and getting it wrong should not
                        mean deleting the group and reassigning everything in it. */}
                      {/* Uncontrolled, so a rejected rename (blank or duplicate)
                        used to leave the typed text sitting in the DOM while state
                        kept the old name — two chips could both read "Need" while
                        the payload still said ["Need", "Want"]. Reset the field
                        explicitly whenever the rename does not take. */}
                      <input
                        data-raw-control="in-place"
                        className="view-editor__chip-input"
                        defaultValue={g}
                        size={Math.max(g.length, 4)}
                        onBlur={(e) => {
                          if (!renameGroup(g, e.target.value)) e.target.value = g
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            e.currentTarget.blur()
                          }
                          if (e.key === 'Escape') {
                            e.currentTarget.value = g
                            e.currentTarget.blur()
                          }
                        }}
                        aria-label={`Rename group ${g}`}
                        maxLength={100}
                      />
                      {/* Native HTML5 drag never fires on a touch screen. The same
                        moveBy the drag uses, as buttons — the ManageFiltersModal
                        pattern — shown where there is no pointer. */}
                      <IconButton
                        size="sm"
                        className="view-editor__chip-move"
                        label={`Move group ${g} earlier`}
                        icon={<ChevronLeft />}
                        noTooltip
                        onClick={() => drag.moveBy(index, -1)}
                        disabled={index === 0}
                      />
                      <IconButton
                        size="sm"
                        className="view-editor__chip-move"
                        label={`Move group ${g} later`}
                        icon={<ChevronRight />}
                        noTooltip
                        onClick={() => drag.moveBy(index, 1)}
                        disabled={index === groupNames.length - 1}
                      />
                      <IconButton
                        size="sm"
                        variant="remove"
                        label={`Remove group ${g}`}
                        icon={<X />}
                        noTooltip
                        onClick={() => removeGroup(g)}
                      />
                    </span>
                  ))}
                  <span className="view-editor__add-group">
                    <Input
                      className="view-editor__add-input"
                      aria-label="New group name"
                      value={newGroup}
                      onChange={(e) => setNewGroup(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addGroup()
                        }
                      }}
                      placeholder="Add a group…"
                      maxLength={100}
                    />
                    <IconButton
                      variant="secondary"
                      label="Add group"
                      icon={<Plus />}
                      onClick={addGroup}
                    />
                  </span>
                </div>
              </DialogSection>

              <DialogSection title="Unassigned categories">
                {/* With no groups, everything is unassigned — hiding the
                    unassigned would render the budget page empty. The grid
                    ignores the flag in that case (viewGrouping.ts); disabling
                    it here says so up front. */}
                <CheckboxField
                  label="Hide unassigned categories"
                  hint={
                    groupNames.length === 0
                      ? 'Add a group first — with no groups, every category is unassigned and hiding them would leave this view empty.'
                      : hideUnassigned
                        ? 'Anything you don’t place is left out of this view — including categories you add later.'
                        : 'Anything you don’t place shows under Unassigned, so new categories don’t go missing.'
                  }
                  checked={effectiveHideUnassigned}
                  disabled={groupNames.length === 0}
                  onCheckedChange={setHideUnassigned}
                />
              </DialogSection>
            </>
          }
        >
          <Field label="View name">
            <Input
              ref={nameRef}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Need / Want / Save"
              maxLength={100}
            />
          </Field>

          <DialogSection title="Where each category goes">
            <div className="view-editor__categories">
              {categories.map((cat) => {
                const a = assignment[cat.id]
                // "Hide unassigned categories" claims every unplaced row. Render
                // that claim on the row itself — a checked, disabled Hide box —
                // or the flag looks like it did nothing.
                const hiddenByFlag = effectiveHideUnassigned && !a?.group && !a?.hidden
                const effectiveHidden = (a?.hidden ?? false) || hiddenByFlag
                return (
                  <div
                    key={cat.id}
                    className={
                      'view-editor__row' + (effectiveHidden ? ' view-editor__row--hidden' : '')
                    }
                  >
                    <span className="view-editor__cat">
                      {cat.name}
                      <span className="view-editor__cat-group">
                        {groupNameById.get(cat.category_group_id)}
                      </span>
                    </span>
                    <Select
                      size="sm"
                      className="view-editor__select"
                      value={a?.group ?? ''}
                      onChange={(e) => assign(cat.id, e.target.value || null)}
                      disabled={a?.hidden}
                      aria-label={`Group for ${cat.name}`}
                    >
                      <option value="">Unassigned</option>
                      {groupNames.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </Select>
                    <label
                      className="view-editor__hide"
                      title={
                        hiddenByFlag
                          ? 'Hidden by “Hide unassigned categories” — assign a group to bring it back'
                          : 'Leave this category out of this view'
                      }
                    >
                      <Checkbox
                        checked={effectiveHidden}
                        disabled={hiddenByFlag}
                        onCheckedChange={() => toggleHidden(cat.id)}
                      />
                      Hide
                    </label>
                  </div>
                )
              })}
            </div>
          </DialogSection>
        </DialogColumns>
      </form>
    </Dialog>
  )
}
