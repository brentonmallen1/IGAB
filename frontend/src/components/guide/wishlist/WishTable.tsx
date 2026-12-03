import { Star } from 'lucide-react'
import type { Wish, WishlistProject } from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { wishRows } from './wishlistTable'

/**
 * The wishlist as a table: every open wish on one screen, to compare.
 *
 * The cards are for living with a wish — its buttons, its cooling-off, its
 * envelope. This is for looking across them: what costs what, what is close,
 * what is still cooling, and why each one is waiting. A row opens the same
 * editor the card's Edit does; everything else stays on the cards.
 */
export function WishTable({
  wishes,
  projects,
  owner,
  onEdit,
}: {
  wishes: Wish[]
  projects: WishlistProject[]
  /** Whose each wish is, in words; left out on a budget of one. */
  owner?: (wish: Wish) => string
  onEdit: (wish: Wish) => void
}) {
  const fmt = useFormatters()
  const rows = wishRows(wishes, projects, fmt, owner)
  const byId = new Map(wishes.map((w) => [w.id, w]))

  return (
    <div className="wish-table__scroll">
      <table className="wish-table">
        <thead>
          <tr>
            <th scope="col">Wish</th>
            {owner && <th scope="col">Owner</th>}
            <th scope="col" className="wish-table__num">
              Cost
            </th>
            <th scope="col" className="wish-table__num">
              Price seen
            </th>
            <th scope="col">Within reach</th>
            <th scope="col">Envelope</th>
            <th scope="col">Cooling until</th>
            <th scope="col">Why I'm waiting</th>
            <th scope="col">Added</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="wish-table__name">
                <button
                  type="button"
                  className="wish-table__open"
                  onClick={() => onEdit(byId.get(row.id)!)}
                  title="Edit this wish"
                >
                  {row.pinned && (
                    <Star size={11} className="wish-table__pin" aria-label="Top priority" />
                  )}
                  {row.name}
                </button>
                {row.project && <span className="wish-table__project">{row.project}</span>}
              </th>
              {owner && <td>{row.owner}</td>}
              <td className="wish-table__num tabular">{row.cost}</td>
              <td className="wish-table__num tabular">
                {row.priceSeen ? (
                  <>
                    <span className={row.priceSeen.below ? 'wish-table__now' : undefined}>
                      {row.priceSeen.price}
                    </span>{' '}
                    <span className="wish-table__seen-on">{row.priceSeen.on}</span>
                  </>
                ) : (
                  '—'
                )}
              </td>
              <td className={row.reachNow ? 'wish-table__now' : undefined}>{row.reach}</td>
              <td>{row.envelope}</td>
              <td>{row.coolingUntil ?? '—'}</td>
              <td className="wish-table__why">{row.why ?? '—'}</td>
              <td>{row.added}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
