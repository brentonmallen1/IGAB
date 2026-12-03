import { useEffect, useRef, type RefObject } from 'react'

/** Why a small panel closed: a press outside it, or Escape. A caller hands
 *  focus back to its trigger on Escape, where the press already put it
 *  somewhere the person chose. */
export type DismissedBy = 'outside' | 'escape'

/**
 * Closes an open panel on a press outside `inside` and on Escape — the
 * behaviour every small popover owes, in one place.
 *
 * Escape is caught in the capture phase and stops there: these panels open
 * inside surfaces that close on Escape themselves (the ⌘K palette, modals),
 * and letting it through meant one press dismissed both. Every ref in
 * `inside` counts as inside, so a portalled panel and its trigger can both be
 * named.
 */
export function useOutsideDismiss(
  open: boolean,
  inside: RefObject<HTMLElement | null>[],
  onDismiss: (by: DismissedBy) => void
) {
  const insideRef = useRef(inside)
  const onDismissRef = useRef(onDismiss)
  useEffect(() => {
    insideRef.current = inside
    onDismissRef.current = onDismiss
  })

  useEffect(() => {
    if (!open) return
    function onPointer(e: MouseEvent) {
      const t = e.target as Node
      if (!insideRef.current.some((r) => r.current?.contains(t))) onDismissRef.current('outside')
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onDismissRef.current('escape')
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])
}
