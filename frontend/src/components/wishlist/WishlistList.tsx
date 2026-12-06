import type { Wish } from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { cn } from '../ui'
import { coolingText } from './coolingText'

interface Props {
  items: Wish[]
  /** The item a link named (`?wish=<id>`), marked so it can be found. */
  currentId?: string | null
}

/**
 * The wanted items: name, where from, price and the cool-off. Bare on
 * purpose: this is the floor the redesign builds on, so it draws only what
 * the server serves and only with the ui primitives' tokens.
 */
export function WishlistList({ items, currentId }: Props) {
  const { formatMoney, formatDate } = useFormatters()

  return (
    <ul className="m-0 flex list-none flex-col gap-xs p-0" aria-label="Wanted">
      {items.map((wish) => (
        <li
          key={wish.id}
          aria-current={wish.id === currentId ? 'true' : undefined}
          className={cn(
            'flex flex-wrap items-baseline gap-x-md gap-y-2xs rounded-md border border-edge bg-raised px-md py-sm',
            wish.id === currentId && 'border-accent'
          )}
        >
          <span className="min-w-0 flex-1 text-base font-medium text-fg">{wish.name}</span>
          {wish.vendor && <span className="text-sm text-fg-secondary">{wish.vendor}</span>}
          <span className="text-base text-fg tabular-nums">{formatMoney(wish.price)}</span>
          <span className="basis-full text-sm text-fg-muted">
            {coolingText(wish.cooling, formatDate)}
          </span>
        </li>
      ))}
    </ul>
  )
}
