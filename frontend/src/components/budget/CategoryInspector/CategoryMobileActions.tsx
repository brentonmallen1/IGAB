import { useState } from 'react'
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Check, Pencil, Trash2, X } from 'lucide-react'
import {
  useArchiveCategories,
  useUnarchiveCategories,
  useUpdateCategory,
} from '../../../api/categories'
import { useDeleteCategoryFlow } from '../DeleteCategoryModal/useDeleteCategoryFlow'
import type { Category } from '../../../types'
import { Button, IconButton, Input } from '../../ui'
import './CategoryMobileActions.css'
import { useAppStore } from '../../../stores/appStore'

interface Props {
  budgetId: string
  category: Category
  /** Called after a destructive action so the sheet can close */
  onDone: () => void
  /** Reorder within the group. Native drag never fires on touch, so the sheet
   *  is where a phone moves a category; absent when the row is first/last or
   *  the grid is showing a view, a filter or a search. */
  onMoveUp?: () => void
  onMoveDown?: () => void
}

/**
 * Rename / hide / delete / move for the mobile inspector sheet — these live
 * behind hover (or a drag handle) on desktop rows, which has no equivalent
 * on touch.
 */
export function CategoryMobileActions({ budgetId, category, onDone, onMoveUp, onMoveDown }: Props) {
  const updateCategory = useUpdateCategory(budgetId)
  const archiveCategories = useArchiveCategories(budgetId)
  const unarchiveCategories = useUnarchiveCategories(budgetId)
  const month = useAppStore((s) => s.selectedMonth)
  const { requestDelete, modal: deleteModal } = useDeleteCategoryFlow(budgetId, onDone)
  const [isRenaming, setIsRenaming] = useState(false)
  const [renameValue, setRenameValue] = useState(category.name)
  const [subtitleValue, setSubtitleValue] = useState(category.subtitle ?? '')

  function commitRename() {
    const name = renameValue.trim()
    const subtitle = subtitleValue.trim() || null
    const changes: { name?: string; subtitle?: string | null } = {}
    if (name && name !== category.name) changes.name = name
    if (subtitle !== (category.subtitle ?? null)) changes.subtitle = subtitle
    if (Object.keys(changes).length > 0) updateCategory.mutate({ id: category.id, ...changes })
    setIsRenaming(false)
  }

  function handleDelete() {
    requestDelete({ kind: 'categories', ids: [category.id], name: category.name })
  }

  if (isRenaming) {
    return (
      <div className="cat-mobile-actions cat-mobile-actions--renaming">
        <div className="cat-mobile-actions__fields">
          <Input
            aria-label="Name"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setIsRenaming(false)
            }}
            placeholder="Name"
            autoFocus
          />
          <Input
            aria-label="Subtitle"
            value={subtitleValue}
            onChange={(e) => setSubtitleValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setIsRenaming(false)
            }}
            placeholder="Subtitle (optional)"
          />
        </div>
        <IconButton
          variant="primary"
          onClick={commitRename}
          label="Save name"
          noTooltip
          icon={<Check />}
        />
        <IconButton
          variant="secondary"
          onClick={() => setIsRenaming(false)}
          label="Cancel rename"
          noTooltip
          icon={<X />}
        />
      </div>
    )
  }

  return (
    <div className="cat-mobile-actions">
      {(onMoveUp || onMoveDown) && (
        <>
          <IconButton
            variant="secondary"
            onClick={onMoveUp}
            disabled={!onMoveUp}
            label={`Move ${category.name} up`}
            noTooltip
            icon={<ArrowUp />}
          />
          <IconButton
            variant="secondary"
            onClick={onMoveDown}
            disabled={!onMoveDown}
            label={`Move ${category.name} down`}
            noTooltip
            icon={<ArrowDown />}
          />
        </>
      )}
      {/* Kept by the app (Interest & fees): the server refuses all three, so
          none is offered. */}
      {!category.is_protected && (
        <Button
          className="cat-mobile-actions__btn"
          onClick={() => {
            setRenameValue(category.name)
            setSubtitleValue(category.subtitle ?? '')
            setIsRenaming(true)
          }}
        >
          <Pencil aria-hidden />
          Rename
        </Button>
      )}
      {/* Archive, not a flag flip: the endpoint refuses while the envelope
          still holds money, and says which one and what to do about it. */}
      {!category.is_protected && (
        <>
          <Button
            className="cat-mobile-actions__btn"
            onClick={() =>
              (category.is_archived ? unarchiveCategories : archiveCategories).mutate({
                ids: [category.id],
                month,
              })
            }
          >
            {category.is_archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
            {category.is_archived ? 'Restore' : 'Archive'}
          </Button>
          <Button variant="danger" className="cat-mobile-actions__btn" onClick={handleDelete}>
            <Trash2 aria-hidden />
            Delete
          </Button>
        </>
      )}
      {deleteModal}
    </div>
  )
}
