import { useId } from 'react'
import type { WishlistView } from '../../stores/wishlistStore'
import { WishCard } from './WishCard'
import { WishTable } from './WishTable'
import { groupMeta } from './wishCopy'
import type { WishGroup } from './wishlistView'

interface Props {
  groups: WishGroup[]
  view: WishlistView
  ownerName: (ownerId: string | null) => string
  currentId: string | null
  money: (amount: number) => string
}

/** The wanted items, group by group: cards under a heading per group, or
 *  one table with a heading row per group. A list that is not grouped is one
 *  group with no heading. */
export function WishGroups({ groups, view, ownerName, currentId, money }: Props) {
  if (view === 'table') return <WishTable groups={groups} ownerName={ownerName} money={money} />
  return (
    <div className="flex flex-col gap-lg">
      {groups.map((group) => (
        <CardGroup
          key={group.key}
          group={group}
          ownerName={ownerName}
          currentId={currentId}
          money={money}
        />
      ))}
    </div>
  )
}

function CardGroup({
  group,
  ownerName,
  currentId,
  money,
}: Omit<Props, 'groups' | 'view'> & { group: WishGroup }) {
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
      {/* Columns by the room the list is given, not the window: a card
          keeps about a quarter of a desktop page at most. */}
      <div className="@container">
        <ul className="m-0 grid list-none grid-cols-1 gap-md p-0 @sm:grid-cols-2 @md:grid-cols-3 @lg:grid-cols-4">
          {group.items.map((wish) => (
            <li key={wish.id} className="flex min-w-0">
              <WishCard
                wish={wish}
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
