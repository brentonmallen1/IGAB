import type { ReactNode } from 'react'
import { cn } from './cn'
import { TONE_SOLID, TONE_TEXT, TONE_WASH, type Tone } from './tones'

export interface BadgeProps {
  tone?: Tone
  children: ReactNode
  /** A leading icon, sized to the text. */
  icon?: ReactNode
  /** On a picture (`MediaSlot`'s `badge`): the tone filled solid, so the
   *  label reads whatever the photo under it is. Elsewhere, the wash. */
  solid?: boolean
  className?: string
}

/**
 * A short label on a thing: its status ("Reconciled", "Bank-pending") or a
 * category of it ("Essential", "Loan"). Not pressable — a chip you can press
 * is a ToggleChip, a Button or a SegmentedControl option.
 *
 * The tone's own colour on a wash of it, at the strength contrast.test.ts
 * holds to AA in every theme. A count in a corner (the attention dot, the
 * unread number) stays `count-badge` in base.css.
 */
export function Badge({ tone = 'neutral', icon, solid, children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-2xs rounded-full border px-sm py-2xs',
        'text-xs leading-none font-medium whitespace-nowrap [&_svg]:size-icon',
        solid ? TONE_SOLID[tone] : [TONE_WASH[tone], TONE_TEXT[tone]],
        className
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </span>
  )
}
