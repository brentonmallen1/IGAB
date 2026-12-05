import { useEffect, useRef } from 'react'
import { mayClearOnEscape } from '../utils/escapeToClear'
import { overlayStackDepth } from '../utils/overlayStack'
import { isEditableTarget } from './useShortcut'

/**
 * Escape clears the selection — unless the key belonged to something else.
 *
 * Wired once, in `FloatingSelectionBar`: every multi-select surface (the
 * register, the budget, payees, the category planner) already draws that
 * bar, so none of them wires its own and none can be forgotten.
 *
 * Two listeners on `window`, at the two ends of the key's journey:
 *
 * - **capture**, first of all: note whether an editor had focus and whether
 *   an overlay was up, while that is still true;
 * - **bubble**, last of all: if the key got this far unclaimed, clear.
 *
 * "Got this far" is the contract with everything else that acts on Escape.
 * A popover that closes on it stops the event (`useOutsideDismiss` does, in
 * capture) so it never arrives here; one with its own listener stops the key
 * when it acts on it. A popover that closes and lets the key carry on will
 * drop the selection behind it in the same press.
 */
export function useEscapeToClear(onClear: () => void) {
  const onClearRef = useRef(onClear)
  useEffect(() => {
    onClearRef.current = onClear
  })

  useEffect(() => {
    let editing = false
    let overlayUp = false
    function before(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      editing = isEditableTarget()
      overlayUp = overlayStackDepth() > 0
    }
    function after(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      if (mayClearOnEscape({ editing, overlayUp, claimed: e.defaultPrevented })) {
        onClearRef.current()
      }
    }
    window.addEventListener('keydown', before, true)
    window.addEventListener('keydown', after)
    return () => {
      window.removeEventListener('keydown', before, true)
      window.removeEventListener('keydown', after)
    }
  }, [])
}
