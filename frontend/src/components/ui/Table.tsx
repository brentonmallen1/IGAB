import type { ReactNode, TdHTMLAttributes, ThHTMLAttributes } from 'react'
import { Surface } from '../common/Surface'
import { cn } from './cn'

export interface TableProps {
  /** What the table lists, for a screen reader ("Bought"). */
  label: string
  /** The header cells, `TableHeaderCell`s. */
  head: ReactNode
  /** The rows, `TableRow`s. */
  children: ReactNode
  /** Placement only. */
  className?: string
}

/**
 * A table read across: a raised section holding a plain grid of rows, its
 * header in the muted small type, rows ruled by a hairline. Wider than its
 * room, it scrolls sideways inside the section (never the page; see
 * one-vertical-scroller: it never scrolls up and down on its own).
 */
export function Table({ label, head, children, className }: TableProps) {
  return (
    <Surface className={cn('overflow-x-auto', className)}>
      <table aria-label={label} className="w-full border-collapse text-sm">
        <thead>
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </Surface>
  )
}

type Align = 'start' | 'end'

export interface TableHeaderCellProps extends Omit<
  ThHTMLAttributes<HTMLTableCellElement>,
  'align'
> {
  /** `end` for figures, so a column of amounts lines up on its last digit. */
  align?: Align
}

export function TableHeaderCell({ align = 'start', className, ...props }: TableHeaderCellProps) {
  return (
    <th
      scope="col"
      className={cn(
        'px-sm py-sm text-xs font-semibold whitespace-nowrap text-fg-muted first:ps-md last:pe-md',
        align === 'end' ? 'text-end' : 'text-start',
        className
      )}
      {...props}
    />
  )
}

export interface TableRowProps {
  /** Marked by the person (a priority): the accent edge at its start
   *  (`edge-mark`, tailwind.css). Say it in words in the row as well. */
  marked?: boolean
  children: ReactNode
  className?: string
}

export function TableRow({ marked = false, children, className }: TableRowProps) {
  return (
    <tr
      data-marked={marked || undefined}
      className={cn(
        'border-t border-edge',
        // On the first cell: a shadow on a <tr> is not painted everywhere.
        marked && '[&>td:first-child]:edge-mark',
        className
      )}
    >
      {children}
    </tr>
  )
}

export interface TableGroupRowProps {
  /** How many columns the table has, so the heading spans them all. */
  colSpan: number
  children: ReactNode
}

/**
 * A heading row inside a table: the rows under it until the next one are a
 * group ("Outdoors  2 items · $508"). One table rather than a table per
 * group, so the columns line up all the way down — a table is for comparing
 * across, and separate tables sized each group's columns to its own rows.
 */
export function TableGroupRow({ colSpan, children }: TableGroupRowProps) {
  return (
    <tr className="border-t border-edge bg-sunken">
      <th
        // No scope: every group shares the one <tbody>, so neither "rowgroup"
        // nor "colgroup" would name the rows this heading is over.
        colSpan={colSpan}
        className="px-md py-xs text-start text-sm font-semibold text-fg"
      >
        {children}
      </th>
    </tr>
  )
}

export interface TableCellProps extends Omit<TdHTMLAttributes<HTMLTableCellElement>, 'align'> {
  align?: Align
  /** Supporting text (a vendor, a date) in the secondary colour; the row's
   *  name and its figures stay body colour. */
  quiet?: boolean
  /** One line, cut with an ellipsis past about a third of a desktop table
   *  (a sentence in a column of short facts); the whole text is its title. */
  clip?: boolean
}

export function TableCell({
  align = 'start',
  quiet = false,
  clip = false,
  className,
  children,
  ...props
}: TableCellProps) {
  return (
    <td
      className={cn(
        'px-sm py-sm align-middle first:ps-md last:pe-md',
        align === 'end' ? 'text-end tabular-nums' : 'text-start',
        quiet ? 'text-fg-secondary' : 'text-fg',
        className
      )}
      {...props}
    >
      {clip ? (
        <span
          className="block max-w-[16rem] truncate"
          title={typeof children === 'string' ? children : undefined}
        >
          {children}
        </span>
      ) : (
        children
      )}
    </td>
  )
}
