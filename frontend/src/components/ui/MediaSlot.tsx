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
   * Without a picture, a stable id (the item's) that picks the placeholder's
   * colour from the theme's chart palette, so each thing keeps one tint and a
   * wall of cards without photos is not a wall of grey. Without it, the
   * plain sunken well.
   */
  tintSeed?: string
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

/** The placeholder tints: each a chart colour washed into the sunken
 *  surface, its icon the same colour, stronger. Literal classes, so Tailwind
 *  sees every one; `--chart-1…8` are each theme's own. */
const TINTS = [
  'bg-[color-mix(in_oklab,var(--chart-1)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-1)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-2)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-2)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-3)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-3)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-4)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-4)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-5)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-5)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-6)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-6)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-7)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-7)_70%,var(--text-muted))]',
  'bg-[color-mix(in_oklab,var(--chart-8)_22%,var(--surface-sunken))] text-[color-mix(in_oklab,var(--chart-8)_70%,var(--text-muted))]',
] as const

/** Which tint a seed gets: a string hash, so one id always lands on one. */
function tintIndex(seed: string): number {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0
  return Math.abs(h) % TINTS.length
}

/**
 * Where a thing's picture goes: a wishlist item's photo on its card, in a
 * table row, in a phone list. Without a picture it is a well with a picture
 * icon, so a list with and without photos keeps one rhythm and nothing
 * pretends to be an image — tinted per thing when given a `tintSeed`, which
 * the household chose over a page of identical grey wells.
 */
export function MediaSlot({ size, src, alt, badge, tintSeed, className }: MediaSlotProps) {
  const ground = !src && tintSeed ? TINTS[tintIndex(tintSeed)] : 'bg-sunken text-fg-muted'
  return (
    <div
      data-slot="media"
      data-tint={!src && tintSeed ? tintIndex(tintSeed) : undefined}
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden',
        ground,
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
