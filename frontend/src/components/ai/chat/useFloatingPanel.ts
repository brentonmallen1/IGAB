import { useLayoutEffect } from 'react'

/** The gap between the floating panel and the window's edges, in px:
 *  `--spacing-sm` in ChatPanel.css. */
const EDGE_GAP = 8

/** How much of the window's right side the floating panel takes: its width
 *  and the gap on either side of it. What a centred bar must stay clear of. */
export function floatingInset(width: number): number {
  return width + EDGE_GAP * 2
}

/**
 * While the panel floats, tell the rest of the page about it through two
 * properties on the document:
 *
 * - `--chat-float-inset`, the right-hand width it covers, so the selection
 *   and reconcile bars centre themselves in the page that is left rather
 *   than under the panel; and
 * - `--chat-float-top`, where the header ends, so the panel starts below
 *   it even when a banner above has pushed the header down (offline).
 *
 * Both are removed when it docks, closes, or the page is a phone's.
 */
export function useFloatingPanel(floating: boolean, width: number) {
  useLayoutEffect(() => {
    const root = document.documentElement
    if (!floating) return
    root.style.setProperty('--chat-float-inset', `${floatingInset(width)}px`)

    const header = document.querySelector<HTMLElement>('.header')
    // Where the header ends, from its own offsets: the shell does not
    // scroll (the page scrolls inside <main>), so its offset from the top
    // of the shell is its place on screen.
    const place = () => {
      if (!header) return
      root.style.setProperty('--chat-float-top', `${header.offsetTop + header.offsetHeight}px`)
    }
    place()
    // A banner arriving above the header moves it without resizing it, so
    // the column it sits in is watched for rows coming and going too.
    const column = header?.parentElement
    const rows = column ? new MutationObserver(place) : null
    if (column) rows?.observe(column, { childList: true, subtree: true })
    window.addEventListener('resize', place)
    return () => {
      rows?.disconnect()
      window.removeEventListener('resize', place)
      root.style.removeProperty('--chat-float-inset')
      root.style.removeProperty('--chat-float-top')
    }
  }, [floating, width])
}
