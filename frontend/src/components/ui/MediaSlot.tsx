import { ImageIcon } from 'lucide-react'
import { cn } from './cn'

export interface MediaSlotProps {
  /**
   * card  the top of a card, full width, a wide band
   * row   beside a name in a phone list, at the tap floor's size
   * thumb beside a name in a table row, a control's height
   */
  size: 'card' | 'row' | 'thumb'
  /** The picture. Without one the slot shows a quiet placeholder. */
  src?: string | null
  /** Required with `src`; the placeholder is decoration and says nothing. */
  alt?: string
  /** Placement only. */
  className?: string
}

const SIZE = {
  // A 5:2 band: about the canvas's picture height on a card a quarter of a
  // desktop page wide, and it keeps that shape at any card width.
  card: 'aspect-[5/2] w-full',
  row: 'size-tap rounded-md',
  thumb: 'size-control-sm rounded-sm',
} as const

const ICON = {
  card: 'size-xl',
  row: 'size-lg',
  thumb: 'size-md',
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
export function MediaSlot({ size, src, alt, className }: MediaSlotProps) {
  return (
    <div
      data-slot="media"
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden bg-sunken text-fg-muted',
        SIZE[size],
        className
      )}
    >
      {src ? (
        <img src={src} alt={alt ?? ''} className="size-full object-cover" />
      ) : (
        <ImageIcon aria-hidden className={ICON[size]} strokeWidth={1.5} />
      )}
    </div>
  )
}
