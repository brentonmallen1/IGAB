import { Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import { cn } from './cn'
import { IconButton } from './IconButton'
import { Input } from './Input'

export interface QuantityInputProps {
  /** How many, a whole number from `min` to `max`. */
  value: number
  onChange: (value: number) => void
  min?: number
  max: number
  /** What is counted, for a screen reader ("How many"). The Field's label
   *  names the box when there is one. */
  label: string
  disabled?: boolean
  /** Placement only. */
  className?: string
}

/**
 * A count: one fewer, the number, one more. The box takes a typed number too;
 * it settles to the nearest whole number in range when it loses focus, and
 * the buttons stop at the ends. Kept here rather than in each form so every
 * "how many" steps, clamps and reads the same.
 */
export function QuantityInput({
  value,
  onChange,
  min = 1,
  max,
  label,
  disabled,
  className,
}: QuantityInputProps) {
  const [text, setText] = useState(String(value))
  // The box follows a value changed from outside (the buttons, Undo); what
  // is being typed is the box's own until it is settled.
  const [shown, setShown] = useState(value)
  if (value !== shown) {
    setShown(value)
    setText(String(value))
  }

  const settle = (raw: string) => {
    const n = Math.round(Number(raw))
    const next = Number.isFinite(n) && raw.trim() !== '' ? Math.min(max, Math.max(min, n)) : value
    setText(String(next))
    if (next !== value) onChange(next)
  }

  return (
    // No group name of its own: the box carries `label`, and the buttons say
    // what they do to it.
    <div className={cn('inline-flex items-center gap-xs', className)}>
      <IconButton
        variant="secondary"
        icon={<Minus aria-hidden />}
        label="One fewer"
        noTooltip
        disabled={disabled || value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      />
      <Input
        aria-label={label}
        inputMode="numeric"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => settle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') settle(e.currentTarget.value)
        }}
        className="w-[4rem] text-center font-semibold tabular-nums"
      />
      <IconButton
        variant="secondary"
        icon={<Plus aria-hidden />}
        label="One more"
        noTooltip
        disabled={disabled || value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      />
    </div>
  )
}
