import { useRef, useState } from 'react'
import { Zap } from 'lucide-react'
import { useFormatters } from '../../../hooks/useFormatters'
import { ContextMenu, type ContextMenuItem } from '../../common/ContextMenu/ContextMenu'
import { FloatingSelectionBar } from '../../common/FloatingSelectionBar/FloatingSelectionBar'
import { useAutoAssignActions } from './useAutoAssignActions'

interface Props {
  budgetId: string
  categoryIds: string[]
}

const RESET = 'reset'

/** Auto-Assign on the selection bar: the inspector's own rows, as a menu
 *  beside the count of what they will act on. */
export function AutoAssignBarButton({ budgetId, categoryIds }: Props) {
  const { formatMoney } = useFormatters()
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const { rows, press, isPending, dialog } = useAutoAssignActions(budgetId, categoryIds)

  const items: ContextMenuItem[] = [
    // By label: Target Amount and Cover + target share one action.
    ...rows.map((row) => ({ id: row.label, label: row.label, shortcut: formatMoney(row.value) })),
    { id: 'divider', label: '', separator: true },
    { id: RESET, label: 'Reset to zero', shortcut: formatMoney(0), danger: true },
  ]

  return (
    <>
      <FloatingSelectionBar.Button
        ref={ref}
        onClick={() => setOpen(true)}
        disabled={isPending}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Zap aria-hidden />
        Auto-assign ({categoryIds.length})
      </FloatingSelectionBar.Button>
      {open && (
        <ContextMenu
          items={items}
          onSelect={(id) => {
            const row = rows.find((r) => r.label === id)
            if (row) press(row)
            else if (id === RESET) press({ action: 'reset' })
          }}
          onClose={() => setOpen(false)}
          anchor={ref}
        />
      )}
      {dialog}
    </>
  )
}
