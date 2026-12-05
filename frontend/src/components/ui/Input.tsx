import { ChevronDown } from 'lucide-react'
import {
  forwardRef,
  type AriaAttributes,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { cn } from './cn'
import { useField } from './fieldContext'

/**
 * Text fields: one look for Input, Textarea and Select, so a row that mixes
 * them lines up — the same height as a Button of the same size.
 *
 * No font-size here on purpose. base.css sizes every control from
 * `--control-font-size` and lifts it to 16px on touch screens, where iOS
 * zooms the page into any smaller field. A field that must be larger sets
 * that property, not `text-*`.
 *
 * Focus is the global ring (base.css), the same as every button. Before this
 * there were five focus looks for fields alone (DialogForm's soft shadow,
 * settings' border-plus-ring, three outline variants).
 */
const fieldBase = [
  'w-full min-w-0 rounded-control border border-input-border bg-input px-sm text-fg',
  'placeholder:text-fg-muted',
  'disabled:cursor-not-allowed disabled:opacity-50',
  'aria-invalid:border-negative',
  'transition-colors duration-150',
]

/** Takes id / aria-describedby / aria-invalid from an enclosing <Field>. */
function fieldAria(
  field: ReturnType<typeof useField>,
  props: Pick<AriaAttributes, 'aria-describedby' | 'aria-invalid'> & { id?: string }
) {
  return {
    id: props.id ?? field?.id,
    'aria-describedby': props['aria-describedby'] ?? field?.describedBy,
    'aria-invalid': props['aria-invalid'] ?? (field?.invalid || undefined),
  }
}

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: 'sm' | 'md'
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, size = 'md', ...props },
  ref
) {
  const field = useField()
  return (
    <input
      ref={ref}
      className={cn(
        fieldBase,
        size === 'sm' ? 'h-control-sm' : 'h-control',
        'phone:min-h-tap',
        className
      )}
      {...props}
      {...fieldAria(field, props)}
    />
  )
})

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, rows = 3, ...props }, ref) {
  const field = useField()
  return (
    <textarea
      ref={ref}
      rows={rows}
      className={cn(fieldBase, 'py-xs leading-normal', className)}
      {...props}
      {...fieldAria(field, props)}
    />
  )
})

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> {
  size?: 'sm' | 'md'
}

/**
 * A native <select>, styled. Deliberately not a custom listbox: on the
 * installed iOS app the native picker is the one a thumb already knows, and
 * a long list scrolls with momentum for free. For a list that needs search
 * or grouping, use the house Combobox.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { className, size = 'md', children, ...props },
  ref
) {
  const field = useField()
  return (
    <span className={cn('relative inline-flex w-full min-w-0', className)}>
      <select
        ref={ref}
        className={cn(
          fieldBase,
          'cursor-pointer appearance-none pr-lg',
          size === 'sm' ? 'h-control-sm' : 'h-control',
          'phone:min-h-tap'
        )}
        {...props}
        {...fieldAria(field, props)}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-sm size-icon -translate-y-1/2 text-fg-muted"
      />
    </span>
  )
})
