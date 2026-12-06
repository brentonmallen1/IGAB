/**
 * Whether a scroll region has more content above or below what is showing.
 *
 * A dialog body that scrolls gave no sign that it did: the last field sat
 * flush against the footer, and the owner reported not knowing there was
 * anything further down. The dialog fades its body's lower edge while this
 * says there is more below, and draws a line under its header once the body
 * has scrolled.
 *
 * Pure, so every branch is a one-line test; `useScrollEdges` does the
 * measuring. `slack` absorbs sub-pixel scroll positions: a body scrolled to
 * the end can report a scrollTop half a pixel short of the maximum.
 */
export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface ScrollEdges {
  above: boolean
  below: boolean
}

export function scrollEdges(
  { scrollTop, scrollHeight, clientHeight }: ScrollMetrics,
  slack = 1
): ScrollEdges {
  return {
    above: scrollTop > slack,
    below: scrollHeight - clientHeight - scrollTop > slack,
  }
}
