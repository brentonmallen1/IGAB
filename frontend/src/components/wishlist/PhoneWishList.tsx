import { useId } from 'react'
import { Link } from 'react-router-dom'
import { wishHref } from '../../utils/wishLink'
import { WishPicture } from './WishPicture'
import { cn } from '../ui'
import { AtYourMark } from './AtYourMark'
import { coolingShort, eachLine } from './wishCopy'
import type { WishGroup } from './wishlistView'

interface Props {
  groups: WishGroup[]
  money: (amount: number) => string
}

/**
 * The wanted items on a phone: one compact row each — picture, name, where
 * from and the cool-off, price — every row a link to the item at the tap
 * floor or taller. A priority's row wears the accent edge at its start.
 */
export function PhoneWishList({ groups, money }: Props) {
  return (
    <div className="flex flex-col gap-sm">
      {groups.map((group) => (
        <PhoneGroup key={group.key} group={group} money={money} />
      ))}
    </div>
  )
}

function PhoneGroup({ group, money }: { group: WishGroup; money: Props['money'] }) {
  const headingId = useId()
  const titled = group.name !== ''
  return (
    <section
      aria-labelledby={titled ? headingId : undefined}
      aria-label={titled ? undefined : 'Wanted'}
    >
      {titled && (
        <h2 id={headingId} className="m-0 pt-sm pb-xs text-sm font-semibold text-fg-secondary">
          {group.name}
        </h2>
      )}
      <ul className="m-0 flex list-none flex-col p-0">
        {group.items.map((wish) => (
          <li key={wish.id} className="border-b border-edge">
            <Link
              to={wishHref(wish.id)}
              replace
              className={cn(
                'relative flex min-h-tap items-center gap-sm py-sm text-fg no-underline',
                wish.is_priority && 'edge-mark ps-sm'
              )}
            >
              <WishPicture wish={wish} size="row" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">
                  {wish.name}
                  {wish.is_priority && <span className="sr-only"> (priority)</span>}
                </span>
                <span className="truncate text-sm text-fg-secondary">
                  {[wish.vendor, coolingShort(wish.cooling)].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-2xs">
                <span className="tabular-nums">{money(wish.total_now)}</span>
                {eachLine(wish, money) && (
                  <span className="text-xs text-fg-secondary tabular-nums">
                    {eachLine(wish, money)}
                  </span>
                )}
                <AtYourMark wish={wish} money={money} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
