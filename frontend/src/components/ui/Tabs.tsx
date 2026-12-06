import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { cn } from './cn'

export interface TabOption<T extends string> {
  value: T
  label: ReactNode
  /** Shown but not available right now. Pressing it still calls
   *  `onValueChange`, so the owner can say why instead of doing nothing. */
  inactive?: boolean
}

export interface TabsProps<T extends string> {
  /** What the tabs choose between, for a screen reader ("Entry method"). */
  label: string
  value: T
  onValueChange: (value: T) => void
  options: TabOption<T>[]
  /** The whole width, shared equally (three tabs across a dialog). */
  fill?: boolean
  className?: string
}

/**
 * A row of tabs that swaps the panel under it: the selected one in the
 * accent, underlined over the accent's wash; the others secondary text. The tab row only; the owner
 * renders the panel for `value`.
 *
 * Arrow keys move between tabs and Enter or Space opens one (manual
 * activation), so arrowing past an inactive tab does not set off its
 * explanation. Only the selected tab is in the Tab order.
 *
 * The editor's entry methods, AI Activity's tabs and the Assign menu each
 * drew their own underline; Reports drew filled pills.
 */
export function Tabs<T extends string>({
  label,
  value,
  onValueChange,
  options,
  fill = false,
  className,
}: TabsProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(e: KeyboardEvent, index: number) {
    const last = options.length - 1
    const to =
      e.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : e.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null
    if (to === null) return
    e.preventDefault()
    refs.current[to]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex border-b border-edge', fill ? 'w-full' : 'w-fit', className)}
    >
      {options.map((o, i) => {
        const selected = o.value === value
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-disabled={o.inactive}
            tabIndex={selected ? 0 : -1}
            onClick={() => onValueChange(o.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              '-mb-px inline-flex h-control cursor-pointer items-center justify-center gap-xs',
              'whitespace-nowrap border-b-2 border-transparent px-md text-sm font-medium',
              'rounded-t-control text-fg-secondary transition-colors duration-150 hover:text-fg',
              'aria-selected:border-accent aria-selected:bg-accent/12 aria-selected:text-accent',
              'aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:text-fg-secondary',
              '[&_svg]:size-icon [&_svg]:shrink-0',
              fill && 'min-w-0 flex-1 phone:px-xs',
              'phone:min-h-tap'
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
