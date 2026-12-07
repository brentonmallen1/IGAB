import { cn } from './cn'

export interface MeterProps {
  /** How far along, from 0 to 1. Clamped, so a figure a day past its end
   *  draws full rather than overflowing. */
  value: number
  /** What it measures, for a screen reader ("Cool-off"). */
  label: string
  /** The value in words, read instead of a percentage ("12 days left"). */
  valueText?: string
  /** Placement only. */
  className?: string
}

/**
 * A thin bar saying how far along something is: a wishlist item's cool-off.
 * The fill is the theme's accent and the track a hairline-strong groove, so
 * the bar reads on a raised card and in a sunken well alike. It was grey on
 * grey, and in the item's dialog it all but vanished into the page.
 *
 * A native `<progress>`, so a screen reader hears its name and value with no
 * ARIA written by hand. Its track and fill are drawn through the browser's
 * own pseudo-elements: the fill's width is the element's value, so nothing
 * here needs an inline style. The wishlist's `.wish__bar` drew the same
 * thing with a width set inline on a span.
 */
export function Meter({ value, label, valueText, className }: MeterProps) {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
  return (
    <progress
      max={100}
      value={Math.round(clamped * 100)}
      aria-label={label}
      aria-valuetext={valueText}
      className={cn(
        // 6px: between the scale's 4 and 8 — 4 was too slight to find.
        'block h-[6px] w-full appearance-none overflow-hidden rounded-full border-0 bg-edge-strong',
        '[&::-webkit-progress-bar]:bg-edge-strong',
        '[&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent',
        '[&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-accent',
        className
      )}
    />
  )
}
