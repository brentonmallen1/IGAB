import type { ReactNode } from 'react'
import { ImageIcon } from 'lucide-react'
import { cn } from './cn'

export interface MediaSlotProps {
  /**
   * card  the top of a card, full width, a wide band
   * row   beside a name in a phone list, at the tap floor's size
   * thumb beside a name in a table row, a control's height
   * picture  the thing's own picture in its dialog, a square beside its
   *          name and price
   */
  size: 'card' | 'row' | 'thumb' | 'picture'
  /** The picture. Without one the slot shows a quiet placeholder. */
  src?: string | null
  /** Required with `src`; the placeholder is decoration and says nothing. */
  alt?: string
  /**
   * A label pinned in the top corner of the picture (a card's "Priority"):
   * a `<Badge solid>`, whose filled ground reads on any photo. A wash
   * badge laid over a picture took its colour from the photo and all but
   * vanished on a light one.
   */
  badge?: ReactNode
  /** Placement only. */
  className?: string
}

const SIZE = {
  // A 5:2 band: about the canvas's picture height on a card a quarter of a
  // desktop page wide, and it keeps that shape at any card width.
  card: 'aspect-[5/2] w-full',
  row: 'size-tap rounded-md',
  thumb: 'size-control-sm rounded-sm',
  // The canvas's 128px square: big enough to tell one tent from another,
  // small enough to sit beside the name and the price.
  picture: 'size-[128px] rounded-md',
} as const

const ICON = {
  card: 'size-xl',
  row: 'size-lg',
  thumb: 'size-md',
  picture: 'size-xl',
} as const

/**
 * Where a thing's picture goes: a wishlist item's photo on its card, in a
 * table row, in a phone list. Without a picture it is a sunken well with a
 * picture icon, the same in every theme, so a list with and without photos
 * keeps one rhythm and nothing pretends to be an image.
 *
 * The old wishlist tinted each placeholder with a hue of its own, which was
 * decoration: colour here marks state, and a missing photo is not one.
 */
export function MediaSlot({ size, src, alt, badge, className }: MediaSlotProps) {
  return (
    <div
      data-slot="media"
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden bg-sunken text-fg-muted',
        SIZE[size],
        className
      )}
    >
      {src ? (
        // No referrer: a picture found on a shop's page is shown from the
        // shop until it is saved, and the shop need not learn from where.
        <img
          src={src}
          alt={alt ?? ''}
          referrerPolicy="no-referrer"
          className="size-full object-cover"
        />
      ) : (
        <ImageIcon aria-hidden className={ICON[size]} strokeWidth={1.5} />
      )}
      {badge && <div className="absolute inset-x-sm top-sm flex">{badge}</div>}
    </div>
  )
}
