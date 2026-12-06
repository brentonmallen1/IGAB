import type { Wish } from '../../api/wishlist'
import { Badge } from '../ui'
import { atYourMark } from './wishCopy'

/** "At your mark" on a card, a table row and a phone row: info, not a
 *  warning — nothing is wrong, and nothing is being nudged. Says nothing to
 *  someone the mark is not for (`atYourMark`). */
export function AtYourMark({
  wish,
  money,
  className,
}: {
  wish: Pick<Wish, 'status' | 'mark' | 'price_now' | 'price_seen'>
  money: (amount: number) => string
  /** Placement only. */
  className?: string
}) {
  const text = atYourMark(wish, money)
  return text ? (
    <Badge tone="info" className={className}>
      {text}
    </Badge>
  ) : null
}
