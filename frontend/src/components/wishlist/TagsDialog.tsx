import { useState } from 'react'
import { apiErrorMessage } from '../../api/client'
import {
  useCreateWishTag,
  useDeleteWishTag,
  useMergeWishTag,
  useRenameWishTag,
  type WishTag,
} from '../../api/wishlist'
import { useUndoToast } from '../../utils/toastUndo'
import { Dialog } from '../common/Dialog/Dialog'
import { Button, Field, Input, Select } from '../ui'
import { tagCounts } from './wishCopy'

interface Props {
  budgetId: string
  tags: WishTag[]
  maxTag: number
  onClose: () => void
}

type Editing =
  { id: string; mode: 'rename'; name: string } | { id: string; mode: 'merge'; into: string }

/**
 * The wishlist's own tags: how many items carry each, and renaming, merging
 * and deleting them. Deleting a tag only takes it off its items. Every
 * change has an Undo.
 */
export function TagsDialog({ budgetId, tags, maxTag, onClose }: Props) {
  const notify = useUndoToast()
  const create = useCreateWishTag(budgetId)
  const rename = useRenameWishTag(budgetId)
  const merge = useMergeWishTag(budgetId)
  const del = useDeleteWishTag(budgetId)
  const [newName, setNewName] = useState('')
  const [newError, setNewError] = useState<string | undefined>()
  const [editing, setEditing] = useState<Editing | null>(null)
  const [rowError, setRowError] = useState<string | undefined>()

  const add = () => {
    const name = newName.trim()
    if (!name) return setNewError('Name the tag')
    setNewError(undefined)
    create.mutate(name, {
      onSuccess: (t) => {
        setNewName('')
        notify(`Added the tag ${t.name}`, 'latest')
      },
      onError: (e) => setNewError(apiErrorMessage(e, 'Could not add the tag')),
    })
  }

  const finish = () => {
    if (!editing) return
    setRowError(undefined)
    const tag = tags.find((t) => t.id === editing.id)
    if (!tag) return setEditing(null)
    if (editing.mode === 'rename') {
      const name = editing.name.trim()
      if (!name) return setRowError('Name the tag')
      if (name === tag.name) return setEditing(null)
      rename.mutate(
        { id: tag.id, name },
        {
          onSuccess: () => {
            setEditing(null)
            notify(`Renamed ${tag.name} to ${name}`, 'latest')
          },
          onError: (e) => setRowError(apiErrorMessage(e, 'Could not rename the tag')),
        }
      )
      return
    }
    const into = tags.find((t) => t.id === editing.into)
    if (!into) return setRowError('Choose the tag to move its items into')
    merge.mutate(
      { id: tag.id, into: into.id },
      {
        onSuccess: () => {
          setEditing(null)
          notify(`Merged ${tag.name} into ${into.name}`, 'latest')
        },
      }
    )
  }

  const remove = (tag: WishTag) =>
    del.mutate(tag.id, { onSuccess: () => notify(`Deleted the tag ${tag.name}`, 'latest') })

  return (
    <Dialog
      title="Wishlist tags"
      onClose={onClose}
      historyKey="wish-tags"
      width="md"
      footer={
        <div className="flex w-full justify-end">
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      }
    >
      <div className="flex items-end gap-sm">
        <Field label="New tag" error={newError} className="min-w-0 flex-1">
          <Input
            value={newName}
            maxLength={maxTag}
            placeholder="Camping"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                add()
              }
            }}
          />
        </Field>
        <Button busy={create.isPending} onClick={add}>
          Add tag
        </Button>
      </div>

      {tags.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">No tags yet. Add one here or from an item.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-edge p-0" aria-label="Tags">
          {tags.map((tag) => {
            const open = editing?.id === tag.id ? editing : null
            return (
              <li key={tag.id} className="flex flex-col gap-sm py-sm">
                {open?.mode === 'rename' ? (
                  <div className="flex flex-wrap items-end gap-sm">
                    <Field label={`Rename ${tag.name}`} error={rowError} className="min-w-0 flex-1">
                      <Input
                        autoFocus
                        value={open.name}
                        maxLength={maxTag}
                        onChange={(e) => setEditing({ ...open, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            finish()
                          }
                        }}
                      />
                    </Field>
                    <Button size="sm" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                    <Button size="sm" busy={rename.isPending} onClick={finish}>
                      Rename
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-sm">
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium text-fg">{tag.name}</span>
                      <span className="text-xs text-fg-muted">{tagCounts(tag)}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setRowError(undefined)
                        setEditing({ id: tag.id, mode: 'rename', name: tag.name })
                      }}
                    >
                      Rename
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={tags.length < 2}
                      title={tags.length < 2 ? 'There is no other tag to merge into' : undefined}
                      onClick={() => {
                        setRowError(undefined)
                        const other = tags.find((t) => t.id !== tag.id)
                        setEditing({ id: tag.id, mode: 'merge', into: other?.id ?? '' })
                      }}
                    >
                      Merge
                    </Button>
                    <Button
                      size="sm"
                      variant="remove"
                      busy={del.isPending && del.variables === tag.id}
                      onClick={() => remove(tag)}
                    >
                      Delete
                    </Button>
                  </div>
                )}
                {open?.mode === 'merge' && (
                  <div className="flex flex-wrap items-end gap-sm">
                    <Field label="Move its items into" error={rowError} className="min-w-0 flex-1">
                      <Select
                        value={open.into}
                        onChange={(e) => setEditing({ ...open, into: e.target.value })}
                      >
                        {tags
                          .filter((t) => t.id !== tag.id)
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Button size="sm" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                    <Button size="sm" busy={merge.isPending} onClick={finish}>
                      Merge
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <p className="m-0 text-xs text-fg-muted">
        Deleting a tag keeps its items; it only takes the tag off them. An item can carry several
        tags.
      </p>
      <p className="m-0 text-xs text-fg-muted">
        These tags are the wishlist’s own: they never appear in the register, and the register’s
        tags never appear here.
      </p>
    </Dialog>
  )
}
