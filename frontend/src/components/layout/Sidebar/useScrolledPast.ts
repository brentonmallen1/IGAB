import { useEffect, useRef, useState, type RefObject } from 'react'
import { scrollParent } from '../../common/Surface/useStuck'

/**
 * Whether an element has scrolled wholly out of its scroll container.
 *
 * `useStuck` answers "is this sticky element pinned"; this answers the
 * neighbouring question, "has that other thing left", for the sidebar's top
 * row, which shows a page switcher once the nav it stands in for is gone.
 * Same mechanism — an IntersectionObserver rooted at the scroller, no
 * geometry read — and the same `scrollParent`.
 *
 * `cover` is whatever is pinned over the scroller's top: the element counts
 * as gone once it is behind that, not only once it is past the scroller's
 * edge. Its height is measured and followed, not passed in as a number — the
 * stylesheet decides it, and it changes when the sidebar collapses.
 */
export function useScrolledPast<T extends HTMLElement>(cover?: RefObject<HTMLElement | null>) {
  const ref = useRef<T>(null)
  const [past, setPast] = useState(false)
  const [coveredTop, setCoveredTop] = useState(0)

  useEffect(() => {
    const el = cover?.current
    if (!el || typeof ResizeObserver === 'undefined') return
    // Fires once on observe, so this is also the first measurement.
    const sizes = new ResizeObserver(() => setCoveredTop(Math.round(el.offsetHeight)))
    sizes.observe(el)
    return () => sizes.disconnect()
  }, [cover])

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => setPast(!entry.isIntersecting), {
      root: scrollParent(el),
      rootMargin: `-${coveredTop}px 0px 0px 0px`,
      threshold: 0,
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [coveredTop])

  return { ref, past }
}
