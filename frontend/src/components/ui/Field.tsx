import { useId, type ReactNode } from 'react'
import { cn } from './cn'
import { FieldContext } from './fieldContext'

export interface FieldProps {
  label: ReactNode
  /** One line under the control: what to type, or what happens. */
  hint?: ReactNode
  /** Replaces the hint while set, and marks the control invalid. */
  error?: ReactNode
  /** Label beside the control instead of above it, at every width — for a
   *  switch, a checkbox or a short select in a settings row. A text field is
   *  never inline: it needs the width. */
  inline?: boolean
  className?: string
  /** Exactly one control: Input, Textarea, Select, or a house picker that
   *  reads `useField()`. */
  children: ReactNode
}

/**
 * A label, a control, and one line of help or error under it — wired so a
 * screen reader hears all three. The control takes its id and
 * aria-describedby from here, so neither is ever written by hand.
 *
 * An error is in words and says what to do ("Enter an amount, like 12.50"),
 * never just "Invalid".
 */
export function Field({ label, hint, error, inline = false, className, children }: FieldProps) {
  const id = useId()
  const note = error ?? hint
  const noteId = note ? `${id}-note` : undefined
  return (
    <FieldContext.Provider value={{ id, describedBy: noteId, invalid: Boolean(error) }}>
      {/* One grid, two arrangements. Stacked: label, control, note. Inline:
          label and note down the left, the control centred on the right. The
          DOM order is the same either way, so a screen reader hears it the same. */}
      <div
        className={cn(
          'grid min-w-0 gap-xs',
          inline && 'grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-2xs',
          className
        )}
      >
        <label
          htmlFor={id}
          className={cn('text-sm font-medium text-fg', inline && 'col-start-1 row-start-1')}
        >
          {label}
        </label>
        <div
          className={cn('flex min-w-0 flex-col', inline && 'col-start-2 row-span-2 row-start-1')}
        >
          {children}
        </div>
        {note && (
          <p
            id={noteId}
            className={cn(
              'text-xs',
              error ? 'text-negative' : 'text-fg-muted',
              inline && 'col-start-1 row-start-2'
            )}
            role={error ? 'alert' : undefined}
          >
            {note}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  )
}
