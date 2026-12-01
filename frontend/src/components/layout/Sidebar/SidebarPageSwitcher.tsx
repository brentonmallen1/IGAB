import { useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { ContextMenu } from '../../common/ContextMenu/ContextMenu'
import { switcherTarget, type NavDestination } from '../navDestinations'

interface Props {
  /** The sidebar's nav, in its order — what the menu lists. */
  destinations: NavDestination[]
  pathname: string
  collapsed: boolean
  onNavigate: (path: string) => void
}

/**
 * The nav, folded into the sidebar's pinned top row once the real one has
 * scrolled away under a long accounts list.
 *
 * A split button. The named half goes straight to a page — the one you are
 * on, or Budget from anywhere the nav does not list, since "back to the
 * budget" is the trip this exists for and should cost one click. The arrow
 * half opens the whole nav.
 *
 * Collapsed, the rail is one icon wide: a single button that opens the menu.
 */
export function SidebarPageSwitcher({ destinations, pathname, collapsed, onNavigate }: Props) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const target = switcherTarget(pathname)

  return (
    <div
      ref={anchor}
      className={`sidebar-switcher ${open ? 'sidebar-switcher--open' : ''} ${collapsed ? 'sidebar-switcher--rail' : ''}`}
    >
      {collapsed ? (
        <button
          type="button"
          className="sidebar-switcher__menu"
          onClick={() => setOpen(true)}
          aria-label="Go to a page"
          aria-haspopup="menu"
          aria-expanded={open}
          title="Go to a page"
        >
          <target.icon size={16} />
        </button>
      ) : (
        <>
          <button
            type="button"
            className="sidebar-switcher__go"
            onClick={() => onNavigate(target.path)}
            title={`Go to ${target.label}`}
          >
            <target.icon size={16} />
            <span>{target.label}</span>
          </button>
          <button
            type="button"
            className="sidebar-switcher__menu"
            onClick={() => setOpen(true)}
            aria-label="All pages"
            aria-haspopup="menu"
            aria-expanded={open}
            title="All pages"
          >
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </>
      )}
      {open && (
        <ContextMenu
          items={destinations.map((d) => ({ id: d.id, label: d.label, icon: d.icon }))}
          onSelect={(id) => {
            setOpen(false)
            const picked = destinations.find((d) => d.id === id)
            if (picked) onNavigate(picked.path)
          }}
          onClose={() => setOpen(false)}
          anchor={anchor}
        />
      )}
    </div>
  )
}
