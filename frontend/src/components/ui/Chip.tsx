import { ChevronDown, X, type LucideIcon } from 'lucide-react'
import { forwardRef, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { CHIP_BASE, CHIP_ON, CHIP_REST, CHIP_REST_PLAIN, CHIP_TEXT } from './chipStyles'
import { cn } from './cn'
import type { Tone } from './tones'

/**
 * The chips of a filter bar: compact controls that narrow what a list shows.
 *
 *   ToggleChip  one filter, on or off ("Overspent 8")
 *   SelectChip  one of a list, behind a native select ("More filters")
 *   ActionChip  a figure that opens what it counts ("$120 overspent")
 *   DateChip    any other day, beside ToggleChips for the common ones
 *   ChipRemove  the ✕ inside a chip that takes it away
 *
 * The chips share one face (chipStyles.ts), so a row of them reads as one set of
 * controls. A choice the person makes once and leaves (a view mode) is a
 * SegmentedControl; an action is a Button.
 */

export interface ToggleChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressed: boolean
  /** What the filter is about. Its words are this colour, on or off. */
  tone?: Tone
}

export const ToggleChip = forwardRef<HTMLButtonElement, ToggleChipProps>(function ToggleChip(
  { pressed, tone = 'neutral', className, type, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-pressed={pressed}
      className={cn(
        CHIP_BASE,
        CHIP_TEXT[tone],
        pressed ? CHIP_ON[tone] : tone === 'neutral' ? CHIP_REST_PLAIN : CHIP_REST,
        className
      )}
      {...props}
    />
  )
})

export interface ActionChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** What the figure says. A toned chip sits on its tone's wash, because the
   *  figure is a state ("$120 overspent", "2 notices to read"); neutral is
   *  the calm grey chip, for a figure that is settled and only opens a list.
   *  Only the tones in use: each needs its own literal hover class. */
  tone?: 'neutral' | 'negative' | 'warning' | 'info'
}

const ACTION_CHIP_TONE = {
  neutral: cn(CHIP_TEXT.neutral, CHIP_REST),
  negative: cn(
    CHIP_TEXT.negative,
    CHIP_ON.negative,
    'font-semibold hover:not-disabled:bg-negative/20'
  ),
  warning: cn(CHIP_TEXT.warning, CHIP_ON.warning, 'font-semibold hover:not-disabled:bg-warning/20'),
  info: cn(CHIP_TEXT.info, CHIP_ON.info, 'font-semibold hover:not-disabled:bg-info/20'),
} as const

/**
 * A figure you can press to open what it counts: the budget header's
 * "overspent" (opens Cover) and "overspent last month" (opens the list),
 * the phone account header's notice count (opens the notices).
 * The filter chips' face, so a row of them reads as one family, but it
 * narrows nothing, so it is never pressed and never "on".
 *
 * These two were hand-made pills (999px corners, their own padding) that
 * drifted from every other chip on the page.
 */
export const ActionChip = forwardRef<HTMLButtonElement, ActionChipProps>(function ActionChip(
  { tone = 'neutral', className, type, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      data-tone={tone}
      className={cn(CHIP_BASE, 'tabular-nums', ACTION_CHIP_TONE[tone], className)}
      {...props}
    />
  )
})

export interface ChipRemoveProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'children' | 'aria-label'
> {
  /** What it takes away, in words ("Remove Groceries"). Required: the ✕ is
   *  not a label. */
  label: string
}

/**
 * The ✕ inside a chip that takes the chip away: a tag on a row, a search
 * filter, a picker's "clear". Drawn in the chip's own colour, so it belongs
 * to the chip it sits in whatever that chip's tone; hover lays that colour's
 * wash behind it rather than fading it in.
 *
 * Chip-sized, because a full IconButton would make every chip a control
 * tall. On a phone its hit area reaches past its face to the tap floor.
 *
 * Three chips drew this three ways (12px at 70% opacity, a 2px-padded
 * circle, a muted glyph with no hover), and the tag chip's had no touch
 * reach at all.
 */
export const ChipRemove = forwardRef<HTMLButtonElement, ChipRemoveProps>(function ChipRemove(
  { label, className, type, ...props },
  ref
) {
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      className={cn(
        'relative inline-flex size-[16px] shrink-0 cursor-pointer items-center justify-center',
        'rounded-full border-0 bg-transparent p-0 text-current',
        'transition-colors duration-150 hover:not-disabled:bg-current/20',
        '[&_svg]:size-[12px]',
        'disabled:cursor-not-allowed disabled:opacity-50',
        // The tap floor without the size: an invisible reach around the face.
        "phone:after:absolute phone:after:-inset-[14px] phone:after:content-['']",
        className
      )}
      {...props}
    >
      <X aria-hidden />
    </button>
  )
})

export interface DateChipProps {
  /** ISO day (yyyy-mm-dd). */
  value: string
  onChange: (value: string) => void
  /** The day shown is this chip's own choice, not a neighbour's ("Today"). */
  pressed: boolean
  /** What the chip reads: "Other", or the day once one is picked. */
  children: ReactNode
  'aria-label': string
  /** Placement only. */
  className?: string
}

/**
 * A chip that picks any day, beside ToggleChips for the common ones
 * ("Today", "Yesterday", then this). The native date input covers the face,
 * invisible, so a tap is the input's own and the phone opens its date
 * wheel; the chip does the drawing. A visible date input squeezed in beside
 * the chips clipped to "09/29/".
 */
export function DateChip({
  value,
  onChange,
  pressed,
  children,
  className,
  'aria-label': ariaLabel,
}: DateChipProps) {
  return (
    <label
      data-slot="date-chip"
      data-pressed={pressed || undefined}
      className={cn(
        CHIP_BASE,
        CHIP_TEXT.neutral,
        pressed ? CHIP_ON.neutral : CHIP_REST_PLAIN,
        // The input is invisible, so its ring would be too.
        'has-[input:focus-visible]:shadow-focus',
        className
      )}
    >
      {children}
      <input
        type="date"
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        onClick={(e) => e.currentTarget.showPicker?.()}
        className="absolute inset-0 size-full cursor-pointer appearance-none border-0 opacity-0"
      />
    </label>
  )
}

export interface SelectChipOption {
  value: string
  label: string
}

export interface SelectChipGroup {
  /** Empty renders the options bare, with no `<optgroup>`. */
  label: string
  options: SelectChipOption[]
}

export interface SelectChipProps {
  value: string
  onChange: (value: string) => void
  groups: SelectChipGroup[]
  /** The option for the empty value, and what the chip reads when nothing is
   *  chosen. */
  placeholder: string
  /** What the empty option reads inside the open list, where the placeholder
   *  names the control rather than the choice ("More filters" → "No
   *  filter"). Defaults to the placeholder. */
  emptyLabel?: string
  icon?: LucideIcon
  /** Carrying a choice rather than sitting at rest: the accent wash. */
  active?: boolean
  title: string
  ariaLabel: string
  /** Full width, the label taking what is left (a picker in a sheet). By
   *  default the label box is a fixed width, so the chip does not change
   *  size with the name chosen. */
  fill?: boolean
  /** Can't apply here; say why in `title`. */
  disabled?: boolean
  /** Drawn inside the chip after the label. The select covers the whole face,
   *  so this is for markers, never controls. */
  children?: ReactNode
  /** Placement only. */
  className?: string
}

/**
 * A chip whose whole face is a native `<select>`, stretched invisibly over
 * it so every pixel is the hit area. Native rather than a custom menu, so
 * keyboard, screen reader and the iPhone's wheel come for free; the face is
 * ours because iOS draws a native select blank when nothing is chosen.
 */
export function SelectChip({
  value,
  onChange,
  groups,
  placeholder,
  emptyLabel,
  icon: Icon,
  active = false,
  title,
  ariaLabel,
  fill = false,
  disabled = false,
  children,
  className,
}: SelectChipProps) {
  // A select keeps focus after a click and browsers count that as
  // focus-visible, so the ring lingered after the person was plainly done.
  // Only drop focus for pointer use: keyboard users change the value with
  // arrow keys and must keep it.
  const viaPointer = useRef(false)

  const chosen = groups.flatMap((g) => g.options).find((o) => o.value === value)
  const label = chosen?.label ?? placeholder

  return (
    <span
      data-slot="select-chip"
      className={cn(
        CHIP_BASE,
        // Carrying a choice: the accent's wash, so the value it holds reads
        // as set without competing with a filled chip that is on.
        active ? cn(CHIP_ON.accent, CHIP_TEXT.accent) : CHIP_REST_PLAIN,
        // The select is invisible, so its ring would be too; the face draws
        // the one ring instead.
        'has-[select:focus-visible]:shadow-focus',
        fill && 'flex w-full',
        disabled && 'opacity-50 [&_select]:cursor-not-allowed',
        className
      )}
    >
      {Icon && <Icon aria-hidden />}
      <span
        data-slot="label"
        title={label}
        className={cn(
          'truncate',
          // A fixed label box: the chip is as wide reading "More filters" as
          // reading the longest saved name. Wider than the scale's steps, so
          // it is written out.
          fill ? 'flex-1 text-left' : 'w-[8.5rem] phone:w-[7rem]'
        )}
      >
        {label}
      </span>
      {children}
      <ChevronDown aria-hidden className="opacity-75" />
      <select
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
        value={value}
        onPointerDown={() => {
          viaPointer.current = true
        }}
        onKeyDown={() => {
          viaPointer.current = false
        }}
        onChange={(e) => {
          onChange(e.target.value)
          if (viaPointer.current) e.currentTarget.blur()
        }}
        title={title}
        aria-label={ariaLabel}
        disabled={disabled}
      >
        <option value="">{emptyLabel ?? placeholder}</option>
        {groups.map((group, i) =>
          group.options.length === 0 ? null : group.label ? (
            <optgroup key={group.label} label={group.label}>
              {group.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ) : (
            group.options.map((o) => (
              <option key={`${i}-${o.value}`} value={o.value}>
                {o.label}
              </option>
            ))
          )
        )}
      </select>
    </span>
  )
}
