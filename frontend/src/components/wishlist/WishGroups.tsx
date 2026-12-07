import { useId } from 'react'
import type { CardSize, WishlistView } from '../../stores/wishlistStore'
import { cn } from '../ui'
import { WishCard } from './WishCard'
import { WishTable } from './WishTable'
import { groupMeta } from './wishCopy'
import type { WishGroup } from './wishlistView'

interface Props {
  groups: WishGroup[]
  view: WishlistView
  cardSize: CardSize
  ownerName: (ownerId: string | null) => string
  currentId: string | null
  money: (amount: number) => string
}

/** The wanted items, group by group: cards under a heading per group, or
 *  one table with a heading row per group. A list that is not grouped is one
 *  group with no heading. */
export function WishGroups({ groups, view, cardSize, ownerName, currentId, money }: Props) {
  if (view === 'table') return <WishTable groups={groups} ownerName={ownerName} money={money} />
  return (
    <div className="flex flex-col gap-lg">
      {groups.map((group) => (
        <CardGroup
          key={group.key}
          group={group}
          size={cardSize}
          ownerName={ownerName}
          currentId={currentId}
          money={money}
        />
      ))}
    </div>
  )
}

/** Columns for each card size, by the room the list is given rather than
 *  the window: the size sets how wide a card may get, so a narrow page shows
 *  fewer of each. Medium keeps a card to about a quarter of a desktop page. */
const COLUMNS: Record<CardSize, string> = {
  big: 'grid-cols-1 @md:grid-cols-2 @lg:grid-cols-3',
  medium: 'grid-cols-1 @sm:grid-cols-2 @md:grid-cols-3 @lg:grid-cols-4',
  small: 'grid-cols-2 @sm:grid-cols-3 @md:grid-cols-4 @lg:grid-cols-6',
}

function CardGroup({
  group,
  size,
  ownerName,
  currentId,
  money,
}: Omit<Props, 'groups' | 'view' | 'cardSize'> & { group: WishGroup; size: CardSize }) {
  const headingId = useId()
  const titled = group.name !== ''
  return (
    <section
      aria-labelledby={titled ? headingId : undefined}
      aria-label={titled ? undefined : 'Wanted'}
      className="flex flex-col gap-sm"
    >
      {titled && (
        <h2
          id={headingId}
          className="m-0 flex items-baseline gap-sm text-base font-semibold text-fg"
        >
          {group.name}
          <span className="text-sm font-normal text-fg-muted">
            {groupMeta(group.items.length, group.total, money)}
          </span>
        </h2>
      )}
      <div className="@container">
        <ul
          className={cn(
            'm-0 grid list-none p-0',
            size === 'small' ? 'gap-sm' : 'gap-md',
            COLUMNS[size]
          )}
        >
          {group.items.map((wish) => (
            <li key={wish.id} className="flex min-w-0">
              <WishCard
                wish={wish}
                size={size}
                ownerName={ownerName(wish.owner_user_id)}
                current={wish.id === currentId}
                money={money}
              />
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
