import { useId, type ReactNode } from 'react'
import { cn } from './cn'
import { FieldContext } from './fieldContext'

export interface FieldProps {
  label: ReactNode
  /** One line under the control: what to type, or what happens. */
  hint?: ReactNode
  /** Replaces the hint while set, and marks the control invalid. */
  error?: ReactNode
  /** Label beside the control instead of above it — for a switch, a
   *  checkbox, a short select or a number in a settings row. A text field is
   *  never inline: it needs the width.
   *
   *  `true` holds at every width (a switch stays beside its words). `'desktop'`
   *  stacks on a phone, where a 180px select beside a paragraph would squeeze
   *  the words into a column a few letters wide. */
  inline?: boolean | 'desktop'
  /** A small button beside the label — "what do these mean?" — that is not
   *  part of the control's name, as it would be inside the <label>. */
  action?: ReactNode
  /** The label is for a screen reader only: a row of controls under a
   *  heading that already says what they are (a split's lines). */
  hideLabel?: boolean
  /** The control is several buttons acting as one (a − 2 + stepper): the
   *  label names the group instead of pointing at one control, which a
   *  <label> would do. */
  group?: boolean
  className?: string
  /** Exactly one control: Input, Textarea, Select, or a house picker that
   *  reads `useField()` — or, with `group`, the group's buttons. */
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
export function Field({
  label,
  hint,
  error,
  inline = false,
  action,
  hideLabel = false,
  group = false,
  className,
  children,
}: FieldProps) {
  const id = useId()
  const labelId = `${id}-label`
  // A group's name is a span the group points at; a <label> would point at
  // one control and name only that.
  const Label = group ? 'span' : 'label'
  const labelFor = group ? { id: labelId } : { htmlFor: id }
  const note = error ?? hint
  const noteId = note ? `${id}-note` : undefined
  // Literal class strings: Tailwind only generates what it can read whole.
  const at =
    inline === true
      ? {
          grid: 'grid-cols-[minmax(0,1fr)_auto] items-center gap-x-md gap-y-2xs',
          label: 'col-start-1 row-start-1',
          control: 'col-start-2 row-span-2 row-start-1',
          note: 'col-start-1 row-start-2',
        }
      : inline === 'desktop'
        ? {
            grid: 'desktop:grid-cols-[minmax(0,1fr)_auto] desktop:items-center desktop:gap-x-md desktop:gap-y-2xs',
            label: 'desktop:col-start-1 desktop:row-start-1',
            control: 'desktop:col-start-2 desktop:row-span-2 desktop:row-start-1',
            note: 'desktop:col-start-1 desktop:row-start-2',
          }
        : null
  return (
    <FieldContext.Provider value={{ id, describedBy: noteId, invalid: Boolean(error) }}>
      {/* One grid, two arrangements. Stacked: label, control, note. Inline:
          label and note down the left, the control centred on the right. The
          DOM order is the same either way, so a screen reader hears it the same.
          content-start: a Field stretched by a form grid (beside one with a
          hint) shared the extra height out among its rows, and its box sat
          lower than its neighbours'. */}
      <div className={cn('grid min-w-0 content-start gap-xs', at?.grid, className)}>
        {action ? (
          <span className={cn('flex items-center gap-xs', at?.label)}>
            <Label {...labelFor} className="text-sm font-medium text-fg-secondary">
              {label}
            </Label>
            {/* A 28px icon button inside a 20px label line: let it overhang
                rather than push the control down. */}
            <span className="-my-xs inline-flex">{action}</span>
          </span>
        ) : (
          <Label
            {...labelFor}
            className={cn(
              'text-sm font-medium text-fg-secondary',
              at?.label,
              hideLabel && 'sr-only'
            )}
          >
            {label}
          </Label>
        )}
        <div
          className={cn('flex min-w-0 flex-col', at?.control)}
          role={group ? 'group' : undefined}
          aria-labelledby={group ? labelId : undefined}
          aria-describedby={group ? noteId : undefined}
        >
          {children}
        </div>
        {note && (
          <p
            id={noteId}
            className={cn('text-xs', error ? 'text-negative' : 'text-fg-muted', at?.note)}
            role={error ? 'alert' : undefined}
          >
            {note}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  )
}
