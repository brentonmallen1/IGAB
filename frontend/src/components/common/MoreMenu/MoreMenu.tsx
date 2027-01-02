import { useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { IconButton, type IconButtonProps } from '../../ui'
import { ContextMenu, type ContextMenuItem } from '../ContextMenu/ContextMenu'

interface Props {
  /** What the menu is about, as the button's name: "More answers". */
  label: string
  items: ContextMenuItem[]
  onSelect: (id: string) => void
  variant?: IconButtonProps['variant']
  size?: IconButtonProps['size']
  disabled?: boolean
  busy?: boolean
}

/**
 * The "…" button and the menu under it: where an action goes that should
 * take a second click, because pressing it by accident costs something.
 */
export function MoreMenu({ label, items, onSelect, ...button }: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  return (
    <>
      <IconButton
        ref={ref}
        label={label}
        icon={<MoreHorizontal />}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        {...button}
      />
      {open && (
        <ContextMenu
          items={items}
          onSelect={onSelect}
          onClose={() => setOpen(false)}
          anchor={ref}
        />
      )}
    </>
  )
}
