import { useEffect, useState, type RefObject } from 'react'
import { scrollEdges, type ScrollEdges } from './scrollEdges'

const NONE: ScrollEdges = { above: false, below: false }

/**
 * Tracks `scrollEdges` for an element: on scroll, and whenever the element or
 * its content changes size (a section unfolding, an error line appearing, the
 * window narrowing until the columns stack).
 */
export function useScrollEdges(ref: RefObject<HTMLElement | null>, enabled = true): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>(NONE)

  useEffect(() => {
    const el = ref.current
    if (!enabled || !el) return
    const update = () => {
      const next = scrollEdges(el)
      setEdges((prev) => (prev.above === next.above && prev.below === next.below ? prev : next))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    // jsdom has no ResizeObserver; there the scroll listener is enough.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    for (const child of Array.from(el.children)) ro?.observe(child)
    return () => {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
    }
  }, [ref, enabled])

  return enabled ? edges : NONE
}
