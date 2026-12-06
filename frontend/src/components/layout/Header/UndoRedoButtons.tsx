import { Redo2, Undo2 } from 'lucide-react'
import { useUndoRedo } from '../../../hooks/useUndoRedo'
import { SHORTCUTS, formatCombo } from '../../../keyboard/shortcuts'
import { IconButton } from '../../ui'

/**
 * Undo and redo, visible.
 *
 * ⌘Z has worked since the change log landed, but a keyboard shortcut nobody
 * is told about is a feature only its author has. These call the same
 * `useUndoRedo` the keys do.
 *
 * Deliberately always enabled rather than greyed out when there is nothing to
 * undo: knowing that would mean polling the change log to colour a button,
 * and the empty case already answers honestly with "Nothing to undo".
 */
export function UndoRedoButtons() {
  const { undo, redo, enabled } = useUndoRedo()
  if (!enabled) return null

  return (
    <div className="header__undo-group">
      {/* The title, not the tooltip: it carries the shortcut, which the
          accessible name already gives as aria-keyshortcuts. */}
      <IconButton
        onClick={undo}
        label="Undo last change"
        noTooltip
        aria-keyshortcuts={SHORTCUTS.undo.combo.replace('mod', 'Meta')}
        title={`Undo last change (${formatCombo(SHORTCUTS.undo.combo)})`}
        icon={<Undo2 />}
      />
      <IconButton
        onClick={redo}
        label="Redo"
        noTooltip
        aria-keyshortcuts={SHORTCUTS.redo.combo.replace('mod', 'Meta')}
        title={`Redo (${formatCombo(SHORTCUTS.redo.combo)})`}
        icon={<Redo2 />}
      />
    </div>
  )
}
