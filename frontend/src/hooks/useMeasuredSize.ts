import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface MeasuredSize {
  width: number
  height: number
}

/**
 * The live pixel size of an element, for what CSS cannot do on its own.
 *
 * - Offset a second sticky element by the height of the first. The budget
 *   grid stacks two sticky rows — the filter bar and the column header — and
 *   the bar wraps to two lines on a narrow window, so its height is not a
 *   constant anyone can type into a stylesheet. A guessed offset shows a
 *   sliver of scrolling rows between them at one width and clips the header
 *   at another.
 * - Change what a component RENDERS by the room it is given, not the
 *   window's width (a container query can restyle, but cannot move a button
 *   into a menu). Ready to Assign folds Months into the Assign menu in a
 *   half-width window this way.
 *
 * Returns zeros until the first measurement, which is the honest starting
 * value: an unmeasured bar contributes no offset.
 */
export function useMeasuredSize<T extends HTMLElement>(): [(node: T | null) => void, MeasuredSize] {
  const [size, setSize] = useState<MeasuredSize>({ width: 0, height: 0 })
  const observerRef = useRef<ResizeObserver | null>(null)

  // A callback ref rather than an effect over a ref object: the node can be
  // swapped or unmounted (the bar is conditional on having a budget), and a
  // callback ref is told about that where an effect on `ref.current` is not.
  const ref = useCallback((node: T | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!node) {
      setSize({ width: 0, height: 0 })
      return
    }
    const measure = (el: Element) => {
      const r = el.getBoundingClientRect()
      setSize((s) =>
        s.width === r.width && s.height === r.height ? s : { width: r.width, height: r.height }
      )
    }
    measure(node)
    // Absent in jsdom and in older Safari; the measurement above still ran,
    // so the layout is correct at mount and merely stops tracking resizes.
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => measure(entry.target))
    observer.observe(node)
    observerRef.current = observer
  }, [])

  useLayoutEffect(() => () => observerRef.current?.disconnect(), [])

  return [ref, size]
}
