import type { AriaAttributes } from 'react'
import { cn } from './cn'
import type { useField } from './fieldContext'

/** The text-field look and Field wiring, shared by Input, Textarea, Select
 *  and AmountInput. Its own file so Input.tsx exports only components. */
export const fieldBase = [
  'w-full min-w-0 rounded-control border border-input-border bg-input px-sm text-fg',
  'placeholder:text-fg-muted',
  'disabled:cursor-not-allowed disabled:opacity-50',
  'aria-invalid:border-negative',
  'transition-colors duration-150',
]

/**
 * The text-field look, for a house control that renders its own <input>
 * (AmountInput evaluates arithmetic as you type) but must match Input when
 * it sits in a Field. One copy: Input itself is built from it.
 */
export function inputLook(size: 'sm' | 'md' = 'md', className?: string) {
  return cn(fieldBase, size === 'sm' ? 'h-control-sm' : 'h-control', 'phone:min-h-tap', className)
}

/** Takes id / aria-describedby / aria-invalid from an enclosing <Field>. */
export function fieldAria(
  field: ReturnType<typeof useField>,
  props: Pick<AriaAttributes, 'aria-describedby' | 'aria-invalid'> & { id?: string }
) {
  return {
    id: props.id ?? field?.id,
    'aria-describedby': props['aria-describedby'] ?? field?.describedBy,
    'aria-invalid': props['aria-invalid'] ?? (field?.invalid || undefined),
  }
}
