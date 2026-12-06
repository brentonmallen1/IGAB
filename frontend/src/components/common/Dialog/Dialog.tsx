import { useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { IconButton } from '../../ui'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { Modal } from '../Modal/Modal'
import { BottomSheet } from '../BottomSheet/BottomSheet'
import { useScrollEdges } from './useScrollEdges'
import './Dialog.css'
import './DialogForm.css'

/**
 * A dialog that is a centred panel on a desktop and a bottom sheet on a phone.
 *
 * `Modal` and `BottomSheet` already handle focus trapping, Escape, the overlay
 * stack, scroll locking and Android back; this picks between them and supplies
 * the panel itself — the header, the close control, and the one scroll region —
 * so a dialog does not have to be assembled from primitives each time. Six
 * components in this repo hand-rolled their own overlay and copied `.overlay`'s
 * CSS into a private class; this is the shape that stops the seventh.
 *
 * Painting is by role, never by `--bg-*`: the panel is `--surface-overlay` and
 * anything inset within it should be a `<Surface variant="sunken">`. A dialog
 * whose sections all share one background is one nobody can read.
 *
 * `width` is required: every dialog says what it holds (see `--dialog-w-*` in
 * base.css). A default is how forty-odd dialogs all ended up 520px wide, tall
 * single columns that scrolled on a screen with room to spare. A form with
 * groups goes in `lg` with `DialogColumns`; the body says when it scrolls by
 * fading its lower edge.
 */
export type DialogWidth = 'sm' | 'md' | 'lg' | 'xl'

export function Dialog({
  title,
  eyebrow,
  description,
  headerActions,
  onClose,
  historyKey,
  className,
  footer,
  width,
  children,
}: {
  title: string
  /** A small line above the title: where the thing is from ("Trailhead
   *  Outfitters"), when the title is the thing itself. */
  eyebrow?: ReactNode
  /** Under the title: the facts the dialog is about, in one or two short
   *  lines ("Trailhead Outfitters · added Oct 31"). */
  description?: ReactNode
  /** Controls about the whole thing, beside the title and before Close
   *  ("Whose", "Edit"). On a phone they open the body instead. */
  headerActions?: ReactNode
  onClose: () => void
  historyKey: string
  /** Extra class on the panel, for callers with their own tokens to set. */
  className?: string
  /** Pinned below the scroll region — actions stay reachable on a long body. */
  footer?: ReactNode
  /** sm: a confirmation. md: prose or a few fields. lg: a grouped form or a
   *  list (up to 75% of the window). xl: a table read across. */
  width: DialogWidth
  children: ReactNode
}) {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  // On a phone the bottom sheet owns the scrolling and its own edges.
  const edges = useScrollEdges(scrollRef, !isMobile)
  const panel = ['dialog', `dialog--${width}`, className].filter(Boolean).join(' ')
  const stacked = eyebrow !== undefined || description !== undefined

  if (isMobile) {
    return (
      <BottomSheet
        open
        onClose={onClose}
        title={title}
        historyKey={historyKey}
        height="full"
        footer={footer}
      >
        <div className={panel}>
          {/* The sheet's own header carries the title; what sits beside it
              on a desktop opens the body here. */}
          {(stacked || headerActions) && (
            <div className="dialog__intro">
              {eyebrow && <p className="dialog__eyebrow">{eyebrow}</p>}
              {description && <div className="dialog__description">{description}</div>}
              {headerActions && <div className="dialog__head-actions">{headerActions}</div>}
            </div>
          )}
          {children}
        </div>
      </BottomSheet>
    )
  }

  return (
    <Modal onClose={onClose} className="dialog__overlay" historyKey={historyKey}>
      <div
        className={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-scrolled={edges.above || undefined}
        data-more-below={edges.below || undefined}
      >
        <div className={stacked ? 'dialog__head dialog__head--stacked' : 'dialog__head'}>
          {stacked ? (
            <div className="dialog__titles">
              {eyebrow && <p className="dialog__eyebrow">{eyebrow}</p>}
              <h3 className="dialog__title">{title}</h3>
              {description && <div className="dialog__description">{description}</div>}
            </div>
          ) : (
            <h3 className="dialog__title">{title}</h3>
          )}
          {headerActions && <div className="dialog__head-actions">{headerActions}</div>}
          <IconButton label="Close" icon={<X />} noTooltip onClick={onClose} />
        </div>
        <div className="dialog__body-frame">
          <div ref={scrollRef} className="dialog__scroll">
            {children}
          </div>
        </div>
        {footer && <div className="dialog__footer">{footer}</div>}
      </div>
    </Modal>
  )
}
