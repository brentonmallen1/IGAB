import { ArrowDown, ArrowUp, ExternalLink, Hourglass } from 'lucide-react'
import type { Wish, WishlistProject } from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import type { DetailsAt } from './WishDetailsSheet'
import { WishPriceSeen } from './WishPriceSeen'
import { coolingLabel, fundingLabel, reachLabel } from './wishlistCopy'

/** What can be done to a wish, the same from its card and its table row. */
export interface WishActions {
  /** The pin cap is reached — an unpinned wish's Prioritize goes quiet. */
  priorityFull: boolean
  onTogglePriority: () => void
  onEdit: () => void
  onDone: () => void
  onDrop: () => void
  onDelete: () => void
  /** Open the wish in full: its figures, its price history, Add a price. */
  onOpen: (at?: DetailsAt) => void
}

interface Props extends WishActions {
  wish: Wish
  project?: WishlistProject | null
  showProject?: boolean
  /** Whose wish it is, in words; left out on a budget of one. */
  owner?: string
  hero?: boolean
  onMoveUp?: () => void
  onMoveDown?: () => void
}

/**
 * One wish: what it costs, where its money lives, how far off it is.
 *
 * While the cooling-off period runs the Done button is there but quiet —
 * the friction is the feature, not a lock. Everything shown is served; the
 * bar is the served progress, net of wishes ahead in the same envelope.
 */
export function WishCard({
  wish,
  project,
  showProject = false,
  owner,
  hero = false,
  priorityFull,
  onTogglePriority,
  onEdit,
  onDone,
  onDrop,
  onDelete,
  onOpen,
  onMoveUp,
  onMoveDown,
}: Props) {
  const fmt = useFormatters()
  const cooling = coolingLabel(wish, fmt)
  const progress = wish.reach && wish.reach.state !== 'unlinked' ? wish.reach.progress : null
  const pct = progress === null ? 0 : Math.round(Math.min(1, Math.max(0, progress)) * 100)

  return (
    <article
      className={`wish ${hero ? 'wish--hero surface' : ''} ${wish.cooling ? 'wish--cooling' : ''}`}
    >
      <div className="wish__head">
        <h4 className="wish__name">
          {wish.url ? (
            <a href={wish.url} target="_blank" rel="noreferrer" className="wish__link">
              {wish.name}
              <ExternalLink size={11} aria-hidden />
            </a>
          ) : (
            wish.name
          )}
        </h4>
        <span className="wish__cost tabular">{fmt.formatMoney(wish.cost)}</span>
      </div>

      <p className="wish__funding">
        {fundingLabel(wish)}
        {owner && (
          <span className="wish__chip" title="Whose wish">
            {owner}
          </span>
        )}
        {showProject && project && <span className="wish__chip">{project.name}</span>}
      </p>

      {progress !== null && (
        <div
          className="wish__bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          aria-label={`${pct}% funded`}
        >
          <div className="wish__bar-fill" style={{ width: `${pct}%` }} />
        </div>
      )}

      <p className={`wish__reach ${wish.reach?.state === 'now' ? 'wish__reach--now' : ''}`}>
        {reachLabel(wish, fmt)}
      </p>
      {cooling && (
        <p className="wish__cooling">
          <Hourglass size={11} aria-hidden />
          {cooling}
        </p>
      )}
      {wish.wait_reason && (
        <p className="wish__why">
          <span className="wish__why-label">Waiting because</span> {wish.wait_reason}
        </p>
      )}
      {wish.notes && <p className="wish__notes">{wish.notes}</p>}
      {/* Every card, link or not: the way into its price history and Add a
          price, as the table's price cell is. */}
      <WishPriceSeen wish={wish} onOpen={onOpen} />

      {/* Every button names its wish. Read aloud, a page of cards was
          "Done, Prioritize, Edit, Drop, Delete, Done, Prioritize, …" — the
          move arrows already did this; the rest did not. */}
      <div className="wish__actions">
        <button
          type="button"
          className={`wish__done ${wish.cooling ? 'wish__done--quiet' : ''}`}
          onClick={onDone}
          aria-label={`Mark ${wish.name} done`}
          title={wish.cooling ? 'Still cooling off — but it is your call' : 'Bought it, or did it'}
        >
          Done
        </button>
        <button
          type="button"
          className="guide-link-button"
          onClick={onTogglePriority}
          disabled={!wish.is_priority && priorityFull}
          aria-label={`${wish.is_priority ? 'Unpin' : 'Prioritize'} ${wish.name}`}
          title={
            !wish.is_priority && priorityFull
              ? 'Top priorities are full — unpin one first'
              : undefined
          }
        >
          {wish.is_priority ? 'Unpin' : 'Prioritize'}
        </button>
        <button
          type="button"
          className="guide-link-button"
          onClick={onEdit}
          aria-label={`Edit ${wish.name}`}
        >
          Edit
        </button>
        {/* The difference between these two decides whether the discipline
            report can count you, and nothing on screen said so. */}
        <button
          type="button"
          className="guide-link-button"
          onClick={onDrop}
          aria-label={`Drop ${wish.name}`}
          title="Decided against it — kept in your history as resisted"
        >
          Drop
        </button>
        <button
          type="button"
          className="guide-link-button wish__delete"
          onClick={onDelete}
          aria-label={`Delete ${wish.name}`}
          title="Remove it entirely, including from your history"
        >
          Delete
        </button>
        {(onMoveUp || onMoveDown) && (
          <span className="wish__move">
            <button
              type="button"
              className="wish__move-button"
              onClick={onMoveUp}
              disabled={!onMoveUp}
              aria-label={`Move ${wish.name} up`}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="wish__move-button"
              onClick={onMoveDown}
              disabled={!onMoveDown}
              aria-label={`Move ${wish.name} down`}
            >
              <ArrowDown size={13} />
            </button>
          </span>
        )}
      </div>
    </article>
  )
}
