import { Check, Minus } from 'lucide-react'
import { Checkbox as RadixCheckbox, Switch as RadixSwitch, ToggleGroup } from 'radix-ui'
import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from 'react'
import { cn } from './cn'
import { useField } from './fieldContext'

/**
 * The on/off and one-of-few controls. Radix supplies the keyboard model and
 * ARIA (role, checked state, arrow keys in a group); the look is ours.
 *
 *   Checkbox          an item in a list the person is picking several of
 *   Switch            a setting that takes effect at once
 *   SegmentedControl  one of 2–5 views or modes, all visible
 *
 * A Switch never sits in a form with a Save button: if nothing happens until
 * Save, it is a Checkbox.
 */

export const Checkbox = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof RadixCheckbox.Root>
>(function Checkbox({ className, ...props }, ref) {
  const field = useField()
  return (
    <RadixCheckbox.Root
      ref={ref}
      id={props.id ?? field?.id}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        'peer inline-flex size-md shrink-0 cursor-pointer items-center justify-center',
        'rounded-sm border border-input-border bg-input text-fg-inverse',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent',
        'data-[state=indeterminate]:border-accent data-[state=indeterminate]:bg-accent',
        'disabled:cursor-not-allowed disabled:opacity-50',
        // Visually 16px; on a phone the hit area reaches the tap floor
        // without moving anything beside it.
        'tap-expand',
        className
      )}
      {...props}
    >
      <RadixCheckbox.Indicator className="flex items-center justify-center">
        {props.checked === 'indeterminate' ? (
          <Minus aria-hidden size={12} strokeWidth={3} />
        ) : (
          <Check aria-hidden size={12} strokeWidth={3} />
        )}
      </RadixCheckbox.Indicator>
    </RadixCheckbox.Root>
  )
})

/** Off: the field's own track (--input-border is held to 3:1 against it).
 *  On: the accent, knob inverted. The settings switch, kept. */
export const Switch = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof RadixSwitch.Root>
>(function Switch({ className, ...props }, ref) {
  const field = useField()
  return (
    <RadixSwitch.Root
      ref={ref}
      id={props.id ?? field?.id}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        // 40×24 with a 16px knob inset 3px (border + p-2xs) that travels
        // 16px: the settings switch's geometry exactly.
        'relative inline-flex h-lg w-[40px] shrink-0 cursor-pointer items-center rounded-full p-2xs',
        'border border-input-border bg-input transition-colors duration-150',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'tap-expand',
        className
      )}
      {...props}
    >
      <RadixSwitch.Thumb
        className={cn(
          'block size-md rounded-full bg-fg-muted transition-transform duration-150',
          'data-[state=checked]:translate-x-md data-[state=checked]:bg-fg-inverse'
        )}
      />
    </RadixSwitch.Root>
  )
})

export interface SegmentedOption<T extends string> {
  value: T
  label: ReactNode
  /** Accessible name when `label` is only an icon. */
  ariaLabel?: string
}

export interface SegmentedControlProps<T extends string> {
  value: T
  onValueChange: (value: T) => void
  options: SegmentedOption<T>[]
  /** What the group chooses, for a screen reader ("Chart period"). */
  label: string
  size?: 'sm' | 'md'
  className?: string
}

/**
 * One of a few, all visible: a sunken track with the chosen segment raised.
 * The Guide's view switch, kept. Never empty — pressing the chosen segment
 * again does nothing, rather than leaving no view selected.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  label,
  size = 'md',
  className,
}: SegmentedControlProps<T>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => {
        if (v) onValueChange(v as T)
      }}
      aria-label={label}
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-2xs rounded-md border border-edge-strong bg-sunken p-2xs',
        className
      )}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          aria-label={o.ariaLabel}
          className={cn(
            'inline-flex cursor-pointer items-center justify-center gap-xs whitespace-nowrap rounded-control',
            'font-medium text-fg-secondary transition-colors duration-150 hover:text-fg',
            'data-[state=on]:bg-raised data-[state=on]:font-semibold data-[state=on]:text-fg',
            'data-[state=on]:shadow-raised',
            '[&_svg]:size-icon',
            size === 'sm' ? 'h-control-sm px-sm text-xs' : 'h-control px-md text-sm',
            'phone:min-h-tap'
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}
