import { Flag } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { Wish } from '../../api/wishlist'
import { wishHref } from '../../utils/wishLink'
import { WishPicture } from './WishPicture'
import { Surface } from '../common/Surface'
import { Badge, Meter } from '../ui'
import { atYourMark, coolingProgress, coolingShort, coolingText, trendText } from './wishCopy'

interface Props {
  wish: Wish
  ownerName: string
  /** The item a link named (`?wish=<id>`). */
  current: boolean
  money: (amount: number) => string
}

/**
 * One wanted item as a card: its picture, where from and whose, the price
 * and which way it moved, why it is being waited on, and how far the
 * cool-off has run. The whole card opens the item (its name is a link
 * stretched over the card), and a priority wears the accent edge and says so.
 * "At your mark" only to someone the mark is for (`atYourMark`).
 */
export function WishCard({ wish, ownerName, current, money }: Props) {
  const progress = coolingProgress(wish)
  const trend = trendText(wish.price_seen, money)
  return (
    <Surface
      as="article"
      pressable
      edge={wish.is_priority ? 'accent' : undefined}
      aria-current={current || undefined}
      className="relative flex w-full min-w-0 flex-col overflow-hidden"
    >
      <WishPicture wish={wish} size="card" />
      {wish.is_priority && (
        <Badge tone="accent" icon={<Flag aria-hidden />} className="absolute top-sm left-sm">
          Priority
        </Badge>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2xs px-md pt-sm pb-md">
        <div className="flex min-w-0 justify-between gap-sm text-xs text-fg-muted">
          <span className="truncate">{wish.vendor ?? 'No vendor'}</span>
          <span className="shrink-0">{ownerName}</span>
        </div>
        <h3 className="m-0 text-base font-semibold text-fg">
          {/* Stretched over the card, so the whole card opens the item and
              the keyboard still lands on one named link. */}
          <Link
            to={wishHref(wish.id)}
            replace
            className="text-fg no-underline after:absolute after:inset-0 hover:underline"
          >
            {wish.name}
          </Link>
        </h3>
        <p className="m-0 flex flex-wrap items-baseline gap-x-sm">
          <span className="text-base text-fg tabular-nums">{money(wish.price)}</span>
          {trend && <span className="text-xs text-fg-muted">{trend}</span>}
          {atYourMark(wish) && (
            <Badge tone="info" className="self-center">
              At your mark
            </Badge>
          )}
        </p>
        {wish.wait_reason && (
          <p className="m-0 truncate text-xs text-fg-secondary" title={wish.wait_reason}>
            {wish.wait_reason}
          </p>
        )}
        <div className="mt-auto flex flex-col gap-xs pt-xs">
          {progress !== null && (
            <Meter value={progress} label="Cool-off" valueText={coolingShort(wish.cooling)} />
          )}
          <p className="m-0 text-xs text-fg-secondary">{coolingText(wish.cooling)}</p>
        </div>
      </div>
    </Surface>
  )
}
