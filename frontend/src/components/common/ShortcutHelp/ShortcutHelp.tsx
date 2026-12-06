import { SHORTCUTS, formatCombo, type ShortcutDef } from '../../../keyboard/shortcuts'
import { Dialog } from '../Dialog/Dialog'
import { DialogSection } from '../Dialog/DialogLayout'
import './ShortcutHelp.css'

interface Props {
  onClose: () => void
}

const GROUPS: ShortcutDef['group'][] = ['Global', 'Transactions']

export function ShortcutHelp({ onClose }: Props) {
  const defs = Object.values(SHORTCUTS) as ShortcutDef[]

  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} historyKey="shortcut-help" width="md">
      {/* A reference read at a glance: the groups sit side by side when the
          dialog has the room, one above the other when it does not. */}
      <div className="shortcut-help__groups">
        {GROUPS.map((group) => (
          <DialogSection key={group} title={group}>
            <ul className="shortcut-help__list">
              {defs
                .filter((d) => d.group === group)
                .map((d) => (
                  <li key={d.combo + d.label} className="shortcut-help__row">
                    <span className="shortcut-help__label">{d.label}</span>
                    <kbd className="kbd">{formatCombo(d.combo)}</kbd>
                  </li>
                ))}
            </ul>
          </DialogSection>
        ))}
      </div>
    </Dialog>
  )
}
