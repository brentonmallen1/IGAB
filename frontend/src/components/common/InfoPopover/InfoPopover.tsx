import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Info, X } from 'lucide-react'
import { useAnchoredPosition } from '../../../hooks/useAnchoredPosition'
import { useOutsideDismiss } from '../../../hooks/useOutsideDismiss'
import { IconButton } from '../../ui'
import './InfoPopover.css'
import { FOCUS_COMPANION } from '../../../hooks/useFocusTrap'

interface Props {
  title: string
  /** Screen-reader name for the trigger — say what it explains, since "info"
   *  on its own tells a screen-reader user nothing about which thing. */
  label?: string
  /** Panel width. The default suits a paragraph or two; explanations with
   *  examples need more room to avoid wrapping every line of code. */
  width?: number
  children: React.ReactNode
}

// Wider than the app's menus because this is prose, not a list of options.
const PANEL_WIDTH = 320
const PANEL_GAP = 6
/** How close to the screen edge the panel may come — wider than the shared
 *  8px default, which is a menu's margin. This panel is a page of text that
 *  routinely fills the height available to it, and text ending 8px from the
 *  top of the screen reads as clipped rather than as placed. */
const PANEL_MARGIN = 20

/**
 * One titled group inside a popover body.
 *
 * The separation an explanation needs is structural, not decorative: a label
 * to enter at, and a gap wider than the text's own line spacing so proximity
 * says "new topic" instead of "next line". Popover copy that skips this reads
 * as one grey block no matter how well it is written — which is what the
 * search help had become.
 *
 * The heading is a real <h3> as well as a visual label, so the structure is
 * there for a screen reader too.
 */
export function InfoSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="info-pop__section">
      <h3 className="section-label info-pop__section-title">{title}</h3>
      {children}
    </section>
  )
}

/**
 * An ⓘ button that opens a small explanation beside it.
 *
 * Shared so that "how does this work?" looks and behaves the same wherever it
 * is asked. Closes on outside click and on Escape, and returns focus to the
 * trigger — a popover that traps focus somewhere unreachable is worse than no
 * popover for anyone navigating by keyboard.
 *
 * The panel is portalled to <body> and positioned fixed rather than absolutely
 * beside the trigger. It has to be: the app shell clips it otherwise —
 * `.main-layout__content` is `overflow: hidden` and `.main-layout__main`
 * scrolls, so an absolutely-positioned panel was cut off at the main column's
 * edge and looked like it slid under the sidebar. No z-index can outrank a
 * clip, and the toolbar it opens from is its own stacking context besides.
 */
export function InfoPopover({ title, label = 'More information', width, children }: Props) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  // panelRef is what makes the placement depend on this popover's own height.
  // Without it, System tags — the longest one in the app — took whatever room
  // was below its ⓘ and squeezed ~700px of content into it, scrolling but
  // effectively unreadable, while several hundred px sat free above.
  const pos = useAnchoredPosition(
    triggerRef,
    open,
    { width: width ?? PANEL_WIDTH, gap: PANEL_GAP, margin: PANEL_MARGIN },
    panelRef
  )

  // Both refs: the panel is portalled, so the trigger's wrapper does not
  // contain it and a click inside the panel would read as "outside".
  useOutsideDismiss(open, [triggerRef, panelRef], (by) => {
    setOpen(false)
    if (by === 'escape') triggerRef.current?.focus()
  })

  return (
    <div className="info-pop">
      <IconButton
        ref={triggerRef}
        size="sm"
        label={label}
        icon={<Info />}
        noTooltip
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      />
      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            {...FOCUS_COMPANION}
            className="info-pop__panel"
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
            }}
            role="dialog"
            aria-label={title}
          >
            <div className="info-pop__header">
              <span className="info-pop__title">{title}</span>
              <IconButton
                size="sm"
                label="Close"
                icon={<X />}
                noTooltip
                onClick={() => {
                  setOpen(false)
                  triggerRef.current?.focus()
                }}
              />
            </div>
            <div className="info-pop__body">{children}</div>
          </div>,
          document.body
        )}
    </div>
  )
}
