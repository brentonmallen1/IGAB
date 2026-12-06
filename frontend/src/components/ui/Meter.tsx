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
 * Grey, because how far a wait has run is a fact, not a state — the accent
 * and the status colours are for what needs attention (design rule 4).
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
        // 4px tall: the spacing token, so it sits on the scale.
        'block h-xs w-full appearance-none overflow-hidden rounded-full border-0 bg-sunken',
        '[&::-webkit-progress-bar]:bg-sunken',
        '[&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-fg-muted',
        '[&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-fg-muted',
        className
      )}
    />
  )
}
