import { ChevronDown, type LucideIcon } from 'lucide-react'
import { forwardRef, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { CHIP_BASE, CHIP_ON, CHIP_REST, CHIP_REST_PLAIN, CHIP_TEXT } from './chipStyles'
import { cn } from './cn'
import type { Tone } from './tones'

/**
 * The chips of a filter bar: compact controls that narrow what a list shows.
 *
 *   ToggleChip  one filter, on or off ("Overspent 8")
 *   SelectChip  one of a list, behind a native select ("More filters")
 *
 * Both share one face (chipStyles.ts), so a row of them reads as one set of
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
