import { Loader2 } from 'lucide-react'
import { forwardRef, type ReactNode } from 'react'
import { Tooltip } from '../common/Tooltip/Tooltip'
import type { ButtonProps } from './Button'
import { buttonVariants } from './buttonVariants'
import { cn } from './cn'

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'asChild' | 'aria-label'> {
  /** What it does, in words. Required: it is the accessible name, and the
   *  tooltip on hover. An icon is not a label. */
  label: string
  icon: ReactNode
  /** No hover tooltip — for an icon whose meaning sits right beside it. */
  noTooltip?: boolean
}

/**
 * A button that is only an icon. Square, ghost unless told otherwise, and on
 * a phone the full tap floor in both directions — a 24px icon button is the
 * most-missed target in the app.
 *
 * `busy` works as it does on Button: a spinner in place of the icon, presses
 * ignored, the label and the focus kept.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    icon,
    noTooltip = false,
    busy = false,
    variant = 'ghost',
    size = 'md',
    className,
    type,
    onClick,
    ...props
  },
  ref
) {
  const button = (
    <button
      ref={ref}
      type={type ?? 'button'}
      aria-label={label}
      className={cn(
        buttonVariants({ variant, size }),
        size === 'sm' ? 'size-control-sm' : 'size-control',
        'px-0 phone:min-w-tap',
        className
      )}
      data-variant={variant ?? 'ghost'}
      aria-busy={busy || undefined}
      onClick={busy ? (e) => e.preventDefault() : onClick}
      {...props}
    >
      {busy ? <Loader2 aria-hidden className="animate-spin" /> : icon}
    </button>
  )
  return noTooltip ? button : <Tooltip content={label}>{button}</Tooltip>
})
