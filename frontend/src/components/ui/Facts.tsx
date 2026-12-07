import type { ReactNode } from 'react'
import { cn } from './cn'

export interface Fact {
  /** What the value is ("Added", "Available this month"). */
  label: ReactNode
  value: ReactNode
  /** Strip only: a small icon before the label, saying at a glance which
   *  figure this is. */
  icon?: ReactNode
  /** Strip only: a short line under the value, so the value stays one figure
   *  ("$812", then "4 things let go"). */
  note?: ReactNode
}

export interface FactsProps {
  items: Fact[]
  /**
   * across  side by side, each label over its value: a few short facts
   *         read as one row (a cool-off's start, length and end)
   * list    one to a line, the label at the start and the value at the
   *         end: a figure beside what it is (an envelope's balance)
   * strip   a page's headline figures: columns split by hairlines, each a
   *         titled heading (icon, small caps), one large figure, and its
   *         note — read at a glance from across the room
   */
  layout?: 'across' | 'list' | 'strip'
  /** Placement only. */
  className?: string
}

/**
 * A few facts, each a label and its value, as a description list. Labels are
 * muted and small; values are the text colour, medium weight, with figures
 * lined up. No box and no edge: a fact is read, not chosen, so it must not
 * look like the control above it. A balance in a bordered box under the
 * envelope picker read as a second picker.
 *
 * A sentence made of facts ("Added Dec 4 · 30-day cool-off ends Jan 3 ·
 * 28 days left") makes the reader parse it to find one date. Here each one
 * has its own place.
 */
export function Facts({ items, layout = 'across', className }: FactsProps) {
  if (layout === 'strip') return <FactStrip items={items} className={className} />
  const across = layout === 'across'
  return (
    <dl
      className={cn(
        'm-0',
        across ? 'flex flex-wrap gap-x-xl gap-y-sm' : 'flex flex-col gap-xs',
        className
      )}
    >
      {items.map((fact, i) => (
        <div
          key={i}
          className={
            across ? 'flex min-w-0 flex-col gap-2xs' : 'flex items-baseline justify-between gap-md'
          }
        >
          {/* In a list the label keeps its line; a long value wraps instead. */}
          <dt className={cn('text-xs text-fg-muted', !across && 'shrink-0')}>{fact.label}</dt>
          <dd className="m-0 text-sm font-medium text-fg tabular-nums">{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/**
 * The strip: no box around a figure (a box reads as a button, which the
 * wishlist's first tiles did), only a hairline between columns. The title is
 * the column's heading, set apart from the grey note by weight, case and its
 * icon, so the eye goes title → figure → note in each.
 */
function FactStrip({ items, className }: Omit<FactsProps, 'layout'>) {
  return (
    <dl className={cn('m-0 flex flex-wrap gap-y-md', className)}>
      {items.map((fact, i) => (
        <div
          key={i}
          className="flex min-w-0 flex-col gap-xs border-s border-edge px-xl first:border-s-0 first:ps-0"
        >
          <dt className="flex items-center gap-xs text-xs font-semibold tracking-wider text-fg-secondary uppercase [&_svg]:size-icon [&_svg]:text-accent">
            {fact.icon}
            {fact.label}
          </dt>
          <dd className="m-0 flex flex-col gap-2xs">
            <span className="text-xl leading-tight font-semibold text-fg tabular-nums">
              {fact.value}
            </span>
            {fact.note && <span className="text-xs text-fg-muted">{fact.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}
