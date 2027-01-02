import { AlertTriangle, CheckCircle2, Info, OctagonAlert, Sparkles, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from './cn'
import { IconButton } from './IconButton'
import { TONE_SOLID, TONE_TEXT, TONE_WASH, type Tone } from './tones'

const ICONS: Record<Tone, ReactNode> = {
  neutral: <Info />,
  info: <Info />,
  accent: <Sparkles />,
  positive: <CheckCircle2 />,
  warning: <AlertTriangle />,
  negative: <OctagonAlert />,
}

export interface BannerProps {
  tone?: Tone
  /** One short line: the news. Optional — a one-sentence banner is just body. */
  title?: ReactNode
  /** The tone filled solid, as `Badge solid` is: for a notice that holds
   *  something up until it is answered. In several themes the info and
   *  accent washes are close to the page's own colour, and a wash alone was
   *  passed over. Its buttons are the `bar` and `barPrimary` variants. */
  solid?: boolean
  children?: ReactNode
  /** Buttons for what to do about it. A Banner offers at most two. */
  actions?: ReactNode
  /** Shows a close button. Only for news that stays true after dismissal. */
  onDismiss?: () => void
  /** Announce it to a screen reader when it appears (it arrived because of
   *  something the person just did). Off for a banner present on load. */
  live?: boolean
  className?: string
}

/**
 * A notice about this page or this section: something to know or to act on.
 *
 * A box — tinted from its tone, with a border in that tone and the icon in
 * it — so it reads as a notice on any surface. The owner's report was that
 * banners blended in; the audit found forty notice families, most a faint
 * wash or plain muted text on the same surface as the content around them.
 * The words stay body text: the tone colours the box, not the sentence.
 *
 * Not for an error inside a form (that is Field's `error`), or a result that
 * goes away by itself (that is a toast).
 */
export function Banner({
  tone = 'info',
  title,
  solid = false,
  children,
  actions,
  onDismiss,
  live = false,
  className,
}: BannerProps) {
  return (
    <div
      role={live ? (tone === 'negative' ? 'alert' : 'status') : undefined}
      data-tone={tone}
      className={cn(
        'flex items-start gap-sm rounded-md border px-md py-sm text-sm',
        solid ? TONE_SOLID[tone] : ['text-fg', TONE_WASH[tone]],
        className
      )}
    >
      {/* The actions sit at the end of the line while the words have room
          (a one-line "4 transactions to review" stays one line), and wrap
          under them when they don't: the words keep at least 16rem. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-md gap-y-xs">
        <div className="flex min-w-0 flex-[1_1_16rem] gap-sm">
          {/* One line tall (1lh), so the icon centres on the first line of
              the words however many lines follow. */}
          <span
            aria-hidden
            className={cn(
              'flex h-[1lh] shrink-0 items-center [&_svg]:size-md',
              !solid && TONE_TEXT[tone]
            )}
          >
            {ICONS[tone]}
          </span>
          <div className="min-w-0">
            {title && <p className="font-semibold">{title}</p>}
            {/* Body text, never secondary: grey on the warm washes falls under
                AA in some palettes (contrast.test.ts). The title is set apart
                by weight alone. */}
            {children && <div>{children}</div>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-sm">{actions}</div>}
      </div>
      {onDismiss && (
        <IconButton
          label="Dismiss"
          icon={<X />}
          size="sm"
          noTooltip
          variant={solid ? 'bar' : 'ghost'}
          onClick={onDismiss}
          className="-my-2xs -mr-xs"
        />
      )}
    </div>
  )
}
