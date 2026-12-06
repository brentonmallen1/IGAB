import { Check, Minus } from 'lucide-react'
import {
  Checkbox as RadixCheckbox,
  RadioGroup as RadixRadioGroup,
  Switch as RadixSwitch,
  ToggleGroup,
} from 'radix-ui'
import { forwardRef, useId, type ComponentPropsWithoutRef, type ReactNode } from 'react'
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

export interface CheckboxFieldProps {
  label: ReactNode
  /** Under the label, in the muted size. Read as the box's description. */
  hint?: ReactNode
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}

/**
 * A box and the sentence it answers, the box on the sentence's first line.
 * Clicking the words ticks it. A form's yes/no question ("Back up first"),
 * or one of several picks in a list.
 *
 * The old dialog checkbox was a native box inside a <label>, centred on the
 * words, so beside a wrapped paragraph it floated at the middle; a modifier
 * class fixed that in some dialogs and not others.
 */
export function CheckboxField({
  label,
  hint,
  checked,
  onCheckedChange,
  disabled,
  className,
}: CheckboxFieldProps) {
  const id = useId()
  return (
    <div className={cn('flex items-start gap-sm', className)}>
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(c) => onCheckedChange(c === true)}
        aria-describedby={hint ? `${id}-hint` : undefined}
        // The box is 16px against a 20px first line: 2px down centres it there.
        className="mt-[2px]"
      />
      <div className="flex min-w-0 flex-col gap-2xs">
        <label
          htmlFor={id}
          className={cn(
            'cursor-pointer text-sm text-fg',
            disabled && 'cursor-not-allowed opacity-50'
          )}
        >
          {label}
        </label>
        {hint && (
          <p id={`${id}-hint`} className="m-0 text-xs text-fg-muted">
            {hint}
          </p>
        )}
      </div>
    </div>
  )
}

export interface RadioOption<T extends string> {
  value: T
  label: ReactNode
  hint?: ReactNode
  /** Under the option's words, outside its label: what this choice needs
   *  next (a picker), shown by the caller only while it is chosen. */
  detail?: ReactNode
  disabled?: boolean
}

export interface RadioGroupProps<T extends string> {
  /** The question, shown above the options like a field's label. */
  label: ReactNode
  value: T
  onValueChange: (value: T) => void
  options: RadioOption<T>[]
  className?: string
}

/**
 * One of a few, each with room to explain itself: the options are sentences,
 * not segment labels. Arrow keys move the choice, as in any radio group.
 * For two to five short words, all visible, use SegmentedControl.
 */
export function RadioGroup<T extends string>({
  label,
  value,
  onValueChange,
  options,
  className,
}: RadioGroupProps<T>) {
  const id = useId()
  return (
    <div className={cn('flex flex-col gap-sm', className)}>
      <span id={`${id}-label`} className="text-sm font-medium text-fg-secondary">
        {label}
      </span>
      <RadixRadioGroup.Root
        value={value}
        onValueChange={(v) => onValueChange(v as T)}
        aria-labelledby={`${id}-label`}
        className="flex flex-col gap-sm"
      >
        {options.map((o) => {
          const itemId = `${id}-${o.value}`
          return (
            <div key={o.value} className="flex items-start gap-sm">
              <RadixRadioGroup.Item
                id={itemId}
                value={o.value}
                disabled={o.disabled}
                aria-describedby={o.hint ? `${itemId}-hint` : undefined}
                className={cn(
                  'mt-[2px] inline-flex size-md shrink-0 cursor-pointer items-center justify-center',
                  'rounded-full border border-input-border bg-input',
                  'data-[state=checked]:border-accent',
                  'disabled:cursor-not-allowed disabled:opacity-50',
                  'tap-expand'
                )}
              >
                <RadixRadioGroup.Indicator className="block size-sm rounded-full bg-accent" />
              </RadixRadioGroup.Item>
              <div className="flex min-w-0 flex-col gap-2xs">
                <label
                  htmlFor={itemId}
                  className={cn(
                    'cursor-pointer text-sm text-fg',
                    o.disabled && 'cursor-not-allowed opacity-50'
                  )}
                >
                  {o.label}
                </label>
                {o.hint && (
                  <p id={`${itemId}-hint`} className="m-0 text-xs text-fg-muted">
                    {o.hint}
                  </p>
                )}
                {o.detail && <div className="mt-xs">{o.detail}</div>}
              </div>
            </div>
          )
        })}
      </RadixRadioGroup.Root>
    </div>
  )
}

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
  /** Can't be chosen right now; say why in `title`. */
  disabled?: boolean
  /** A tooltip: what the option means, or why it is disabled. */
  title?: string
}

export interface SegmentedControlProps<T extends string> {
  value: T
  onValueChange: (value: T) => void
  options: SegmentedOption<T>[]
  /** What the group chooses, for a screen reader ("Chart period"). */
  label: string
  size?: 'sm' | 'md'
  /** The whole width, segments shared equally — two sentence-long modes
   *  in a dialog, where a fit-to-content track left a ragged gap. */
  fill?: boolean
  className?: string
}

/**
 * One of a few, all visible: a sunken track with the chosen segment filled
 * in the accent (on reads as filled everywhere; design-system.md step 8).
 * The Guide's view switch, kept. Never empty — pressing the chosen segment
 * again does nothing, rather than leaving no view selected.
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  label,
  size = 'md',
  fill = false,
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
        'inline-flex shrink-0 items-center gap-2xs rounded-md border border-edge-strong bg-sunken p-2xs',
        fill ? 'flex w-full' : 'w-fit',
        className
      )}
    >
      {options.map((o) => (
        <ToggleGroup.Item
          key={o.value}
          value={o.value}
          aria-label={o.ariaLabel}
          disabled={o.disabled}
          title={o.title}
          className={cn(
            'inline-flex cursor-pointer items-center justify-center gap-xs whitespace-nowrap rounded-control',
            'font-medium text-fg-secondary transition-colors duration-150',
            'hover:not-disabled:data-[state=off]:text-fg',
            'disabled:cursor-not-allowed disabled:opacity-50',
            'data-[state=on]:bg-accent data-[state=on]:font-semibold data-[state=on]:text-fg-inverse',
            '[&_svg]:size-icon',
            size === 'sm' ? 'h-control-sm px-sm text-xs' : 'h-control px-md text-sm',
            fill && 'min-w-0 flex-1',
            'phone:min-h-tap'
          )}
        >
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  )
}
