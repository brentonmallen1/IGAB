import type { ReactNode } from 'react'
import { Dialog, type DialogWidth } from '../common/Dialog/Dialog'

/**
 * The shared dialog, carrying the one thing that is the Guide's own.
 *
 * Node cards rendered inside a dialog have no stage ancestor to take
 * `--stage-color` from, so `.guide-dialog` supplies the fallback. Everything
 * else — the desktop/mobile branch, the header, the scroll region — is
 * `common/Dialog`, which is where it belongs now that more than the Guide
 * needs it.
 *
 * `width` is forwarded to Dialog. Every caller outside the wishlist names it;
 * the wishlist's dialogs still take `md` from the default here until their
 * redesign sizes them, and then the default goes and the prop is required,
 * as it is on Dialog.
 */
export function GuideDialog({
  title,
  onClose,
  historyKey,
  width = 'md',
  footer,
  children,
}: {
  title: string
  onClose: () => void
  historyKey: string
  /** Dialog's width: see `DialogWidth`. */
  width?: DialogWidth
  /** Dialog's pinned footer, for the actions. */
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      historyKey={historyKey}
      width={width}
      className="guide-dialog"
      footer={footer}
    >
      {children}
    </Dialog>
  )
}
