import { Check, Pencil, Star, StarOff, Trash2, X } from 'lucide-react'
import type { Wish, WishlistProject } from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import type { WishActions } from './WishCard'
import { wishRows } from './wishlistTable'

/**
 * The wishlist as a table: every open wish on one screen, to compare.
 *
 * The cards are for living with a wish — its buttons, its cooling-off, its
 * envelope. This is for looking across them: what costs what, what is close,
 * what is still cooling, and why each one is waiting. Each row has the
 * card's own actions, from the same handlers (`WishActions`), so nothing
 * needs a switch back to the cards to be done.
 */
export function WishTable({
  wishes,
  projects,
  owner,
  actionsFor,
}: {
  wishes: Wish[]
  projects: WishlistProject[]
  /** Whose each wish is, in words; left out on a budget of one. */
  owner?: (wish: Wish) => string
  actionsFor: (wish: Wish) => WishActions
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
            {/* Named by aria-label: a visually hidden span is positioned
                against <main>, outside this scroller, and widened the page. */}
            <th scope="col" aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const wish = byId.get(row.id)!
            const act = actionsFor(wish)
            return (
              <tr key={row.id}>
                <th scope="row" className="wish-table__name">
                  <button
                    type="button"
                    className="wish-table__open"
                    onClick={act.onEdit}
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
                <td className="wish-table__actions">
                  {rowActions(wish, act).map((b) => (
                    <button
                      key={b.key}
                      type="button"
                      className={`wish-table__act ${b.className ?? ''}`}
                      onClick={b.onClick}
                      disabled={b.disabled}
                      aria-label={b.label}
                      title={b.title}
                    >
                      {b.icon}
                      {/* Words on a touch screen, where a title never shows:
                          Drop and Delete are not the same thing. */}
                      <span className="wish-table__act-word" aria-hidden>
                        {b.word}
                      </span>
                    </button>
                  ))}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

interface RowAction {
  key: string
  icon: React.ReactNode
  word: string
  label: string
  title: string
  onClick: () => void
  disabled?: boolean
  className?: string
}

/** A row's actions, worded as the card words them. */
function rowActions(wish: Wish, act: WishActions): RowAction[] {
  const pinFull = !wish.is_priority && act.priorityFull
  return [
    {
      key: 'done',
      icon: <Check size={14} />,
      word: 'Done',
      label: `Mark ${wish.name} done`,
      title: wish.cooling ? 'Still cooling off — but it is your call' : 'Bought it, or did it',
      onClick: act.onDone,
      // Quiet while it cools, as on the card: the friction is the feature.
      className: wish.cooling ? 'wish-table__act--quiet' : undefined,
    },
    {
      key: 'pin',
      icon: wish.is_priority ? <StarOff size={14} /> : <Star size={14} />,
      word: pinFull ? 'Pins full' : wish.is_priority ? 'Unpin' : 'Pin',
      label: `${wish.is_priority ? 'Unpin' : 'Prioritize'} ${wish.name}`,
      title: pinFull
        ? 'Top priorities are full — unpin one first'
        : wish.is_priority
          ? 'Unpin'
          : 'Prioritize',
      onClick: act.onTogglePriority,
      disabled: pinFull,
    },
    {
      key: 'edit',
      icon: <Pencil size={14} />,
      word: 'Edit',
      label: `Edit ${wish.name}`,
      title: 'Edit',
      onClick: act.onEdit,
    },
    {
      key: 'drop',
      icon: <X size={14} />,
      word: 'Drop',
      label: `Drop ${wish.name}`,
      title: 'Decided against it — kept in your history as resisted',
      onClick: act.onDrop,
    },
    {
      key: 'delete',
      icon: <Trash2 size={14} />,
      word: 'Delete',
      label: `Delete ${wish.name}`,
      title: 'Remove it entirely, including from your history',
      onClick: act.onDelete,
      className: 'wish-table__act--delete',
    },
  ]
}
