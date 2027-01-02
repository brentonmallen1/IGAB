import { useEffect, type RefObject } from 'react'

/**
 * Moves the keyboard into a popup when it opens, and back to the control that
 * opened it when it closes.
 *
 * A popup is portalled to the end of <body>, so Tab from its button went on
 * through the page behind it and never reached it: a menu or a period picker
 * opened from the keyboard could not be used from there.
 *
 * Focus already inside (a search box that took it) is left alone, and so is
 * focus that has gone on somewhere else by the time the popup closes.
 */
export function usePopupFocus(
  /** The popup is drawn and where it belongs. A hidden element takes no focus. */
  placed: boolean,
  popupRef: RefObject<HTMLElement | null>,
  /** The control it hangs from, or a box around it; null for a popup opened
   *  at a point. */
  openerRef: RefObject<HTMLElement | null> | null,
  /** What takes focus, as a selector inside the popup; else the popup itself. */
  firstSelector?: string
) {
  useEffect(() => {
    const popup = popupRef.current
    const anchor = openerRef?.current
    if (!placed || !popup || !anchor) return
    // The page switcher hangs its menu from the box around its button, and a
    // box cannot take focus back.
    const at = document.activeElement
    const opener = at instanceof HTMLElement && anchor.contains(at) ? at : anchor
    let closed = false
    // A dialog's focus trap learns of a new popup from a MutationObserver. Its
    // callback is a microtask queued before this one, and until it has run the
    // trap pulls focus straight back out.
    queueMicrotask(() => {
      if (closed || popup.contains(document.activeElement)) return
      const first = firstSelector ? popup.querySelector<HTMLElement>(firstSelector) : popup
      first?.focus({ preventScroll: true })
    })
    return () => {
      closed = true
      const now = document.activeElement
      if (!now || now === document.body || popup.contains(now))
        opener.focus({ preventScroll: true })
    }
  }, [placed, popupRef, openerRef, firstSelector])
}
