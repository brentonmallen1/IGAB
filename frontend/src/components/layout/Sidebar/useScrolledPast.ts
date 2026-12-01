import { useEffect, useRef, useState } from 'react'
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
 * `coveredTop` is how much of the scroller's top is hidden under something
 * pinned there: the element counts as gone once it is behind that, not only
 * once it is past the scroller's edge.
 */
export function useScrolledPast<T extends HTMLElement>(coveredTop = 0) {
  const ref = useRef<T>(null)
  const [past, setPast] = useState(false)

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
