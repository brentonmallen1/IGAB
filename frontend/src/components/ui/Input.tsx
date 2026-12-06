import { ChevronDown, Lock } from 'lucide-react'
import {
  forwardRef,
  type ReactNode,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { cn } from './cn'
import { useField } from './fieldContext'
import { fieldAria, fieldBase, inputLook, type InputSize } from './inputLook'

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
export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** sm in toolbars, md in forms, lg for the one field a form is about. */
  size?: InputSize
  /**
   * `bare`: no box of its own, for an input inside something that already
   * draws the field — a phone sheet's labelled row ("Memo  Optional note…"),
   * where a second border inside the row's would be a box in a box. The
   * container owns the edge and the height; the input only the text.
   */
  look?: 'field' | 'bare'
}

/** The bare look: text, placeholder and disabled state, and nothing else. */
const BARE = cn(
  'w-full min-w-0 border-0 bg-transparent p-0 text-fg',
  'placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50'
)

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, size = 'md', look = 'field', ...props },
  ref
) {
  const field = useField()
  return (
    <input
      ref={ref}
      data-look={look === 'bare' ? 'bare' : undefined}
      className={look === 'bare' ? cn(BARE, className) : inputLook(size, className)}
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

/**
 * A value that cannot be changed here, drawn as the field box it would be:
 * sunken, muted, a lock before it. Inside a Field the label names it (an
 * <output> is labelable), and the hint says why it is locked — a disabled
 * input would say "not now" without ever saying why.
 *
 * A reconciled row's Cleared state, an account a row cannot leave.
 */
export function LockedValue({ children, className }: { children: ReactNode; className?: string }) {
  const field = useField()
  return (
    <output
      {...fieldAria(field, {})}
      className={inputLook(
        'md',
        cn(
          'flex cursor-not-allowed items-center gap-xs bg-sunken text-fg-muted',
          '[&_svg]:size-icon [&_svg]:shrink-0',
          className
        )
      )}
    >
      <Lock aria-hidden />
      <span className="truncate">{children}</span>
    </output>
  )
}
