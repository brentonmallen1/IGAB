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
export function inputLook(size: InputSize = 'md', className?: string) {
  return cn(fieldBase, HEIGHT[size], 'phone:min-h-tap', className)
}

/**
 * sm  toolbars and dense rows
 * md  forms
 * lg  the one field a form is about — a wishlist item's name — larger and
 *     semibold, so it reads as the title of what is being written. Its size
 *     is `--control-font-size` (base.css), never `text-*`, so the phone's
 *     16px floor still applies.
 */
export type InputSize = 'sm' | 'md' | 'lg'

const HEIGHT: Record<InputSize, string> = {
  sm: 'h-control-sm',
  md: 'h-control',
  lg: 'h-tap font-semibold [--control-font-size:var(--font-size-md)]',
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
