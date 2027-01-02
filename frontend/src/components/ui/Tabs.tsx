import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react'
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
  /**
   * Gives each tab an id (`tabId`) and the selected one `aria-controls` the
   * panel's (`tabPanelId`), so a panel the owner renders can name itself by
   * its tab (`aria-labelledby`). From `useId()`. `PanelTabs` passes it.
   */
  idPrefix?: string
}

/** A tab's id, under the prefix its row was given. */
function tabId(prefix: string, value: string): string {
  return `${prefix}-tab-${value}`
}

/** The id of the panel a row of tabs swaps. */
function tabPanelId(prefix: string): string {
  return `${prefix}-panel`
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
  idPrefix,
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

  // A row wider than its space scrolls sideways instead of running off the
  // edge. The scroller is a wrapper, not the tablist: a scroller clips at its
  // padding box, and the selected tab's underline sits one pixel into the
  // tablist's border, so overflow on the tablist itself cut it short. Guide
  // tools, the card walkthrough, AI settings and the import rail each set
  // their own overflow on the tablist before this. `min-h-fit`, because a
  // scroller in a flex column may shrink to nothing: the category panel, whose
  // sections are taller than it, squeezed its tabs to zero height.
  return (
    <div className={cn('max-w-full min-h-fit overflow-x-auto', fill ? 'w-full' : 'w-fit')}>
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
              id={idPrefix ? tabId(idPrefix, o.value) : undefined}
              aria-controls={idPrefix && selected ? tabPanelId(idPrefix) : undefined}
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
    </div>
  )
}

export interface PanelTab<T extends string> extends TabOption<T> {
  /** What the tab shows when it is selected. */
  content: ReactNode
}

export interface PanelTabsProps<T extends string> {
  /** What the tabs choose between, for a screen reader ("Item settings"). */
  label: string
  value: T
  onValueChange: (value: T) => void
  tabs: PanelTab<T>[]
  /**
   * For a side panel that scrolls and whose sections pad themselves (the
   * category panel): the panel is only as tall as the selected tab, and adds
   * no padding. A dialog holds still at its tallest tab; a scrolling panel
   * held there would scroll through blank space under its short tabs.
   */
  flush?: boolean
}

/**
 * Tabs across the top of a panel and the selected one's content under them:
 * one group of settings at a time instead of every group stacked. Made for a
 * dialog's side panel (`DialogColumns`' `aside`), where the wishlist item
 * stacked Envelope, Price watch, Tags and Notes into the tallest thing in the
 * dialog, every group as loud as the next.
 *
 * Controlled, so the owner can open the tab an error is on. A value with no
 * tab (one that was taken away) shows the first.
 *
 * Every tab's content is drawn, stacked in one grid cell, and only the
 * selected one is visible; the others are `inert`, so they take no focus and
 * a screen reader skips them. The panel is therefore always as tall as its
 * tallest tab and switching never resizes it. Drawing only the selected one
 * made a centred dialog jump at both edges on every switch.
 *
 * With one tab there is nothing to choose between, so there is no strip: the
 * content alone, padded as a panel would be.
 *
 * The WAI-ARIA tabs pattern: the selected tab controls the one panel
 * (`aria-controls`), and the panel is named by that tab (`aria-labelledby`).
 */
export function PanelTabs<T extends string>({
  label,
  value,
  onValueChange,
  tabs,
  flush = false,
}: PanelTabsProps<T>) {
  const id = useId()
  const current = tabs.find((t) => t.value === value) ?? tabs[0]
  if (tabs.length === 1) return <div className="flex flex-col gap-md p-md">{current.content}</div>
  return (
    <>
      <Tabs
        label={label}
        fill
        value={current.value}
        onValueChange={onValueChange}
        options={tabs.map(({ value: v, label: l, inactive }) => ({ value: v, label: l, inactive }))}
        className="px-sm pt-xs"
        idPrefix={id}
      />
      <div className="grid">
        {tabs.map((t) => {
          const shown = t.value === current.value
          return (
            <div
              key={t.value}
              role={shown ? 'tabpanel' : undefined}
              id={shown ? tabPanelId(id) : undefined}
              aria-labelledby={shown ? tabId(id, t.value) : undefined}
              aria-hidden={shown ? undefined : true}
              inert={!shown}
              className={cn(
                'col-start-1 row-start-1 min-w-0 flex-col',
                !flush && 'gap-md p-md',
                shown || !flush ? 'flex' : 'hidden',
                !shown && !flush && 'invisible'
              )}
            >
              {t.content}
            </div>
          )
        })}
      </div>
    </>
  )
}
