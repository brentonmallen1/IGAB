import type { VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { Slot } from 'radix-ui'
import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { buttonVariants } from './buttonVariants'
import { cn } from './cn'

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  /** Render the child element (a router <Link>, an <a>) with button styling. */
  asChild?: boolean
  /** Working: a spinner before the label, and further presses are ignored. */
  busy?: boolean
}

/** See buttonVariants.ts for what each variant is for. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, asChild = false, busy = false, type, children, onClick, ...props },
  ref
) {
  const classes = cn(buttonVariants({ variant, size }), className)
  if (asChild) {
    return (
      <Slot.Root ref={ref} className={classes} {...props}>
        {children}
      </Slot.Root>
    )
  }
  return (
    <button
      ref={ref}
      // A button inside a form submits it unless it says otherwise; that
      // default has posted half-filled forms from a "Cancel".
      type={type ?? 'button'}
      className={classes}
      aria-busy={busy || undefined}
      // Not `disabled`: a busy primary stays focusable and keeps its label
      // readable; it just does nothing until the work is done.
      onClick={busy ? (e) => e.preventDefault() : onClick}
      {...props}
    >
      {busy && <Loader2 aria-hidden className="animate-spin" />}
      {children}
    </button>
  )
})
