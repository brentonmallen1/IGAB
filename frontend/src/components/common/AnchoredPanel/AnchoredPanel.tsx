import { useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { FOCUS_COMPANION } from '../../../hooks/useFocusTrap'
import { useAnchoredPosition } from '../../../hooks/useAnchoredPosition'
import { usePopupFocus } from '../../../hooks/usePopupFocus'
import { useOutsideDismiss } from '../../../hooks/useOutsideDismiss'
import type { AnchorOptions } from '../../../utils/anchoredPosition'
import './AnchoredPanel.css'

interface Props extends Pick<AnchorOptions, 'gap' | 'margin'> {
  /** The button it hangs from, which opens and closes it. */
  anchorRef: RefObject<HTMLButtonElement | null>
  open: boolean
  onClose: () => void
  /** The dialog's name. */
  label: string
  width: number
  children: ReactNode
}

/**
 * The floating panel under a button: an explanation, a set of choices.
 *
 * Portalled to <body> and fixed, because the app shell clips anything that is
 * not: `.main-layout__content` hides its overflow and no z-index outranks a
 * clip. A press outside or Escape closes it. Opening it moves the keyboard in,
 * and closing it hands focus back to the button, unless a press has put it
 * somewhere the person chose.
 */
export function AnchoredPanel({
  anchorRef,
  open,
  onClose,
  label,
  width,
  gap,
  margin,
  children,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null)
  const pos = useAnchoredPosition(anchorRef, open, { width, gap, margin }, panelRef)
  // Both refs: the panel is portalled, so a press inside it is outside the
  // button's own wrapper.
  useOutsideDismiss(open, [anchorRef, panelRef], onClose)
  usePopupFocus(pos !== null, panelRef, anchorRef)
  if (!pos) return null
  return createPortal(
    <div
      ref={panelRef}
      {...FOCUS_COMPANION}
      className="anchored-panel"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      style={{
        top: pos.top,
        bottom: pos.bottom,
        left: pos.left,
        width: pos.width,
        maxHeight: pos.maxHeight,
      }}
    >
      {children}
    </div>,
    document.body
  )
}
