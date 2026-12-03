import { useRef, useState } from 'react'
import { Check, Columns3, MoreHorizontal, Pencil, Star, StarOff, Trash2, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Wish, WishlistProject } from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useOutsideDismiss } from '../../../hooks/useOutsideDismiss'
import { useGuideStore } from '../../../stores/guideStore'
import { ContextMenu } from '../../common/ContextMenu/ContextMenu'
import type { WishActions } from './WishCard'
import {
  offeredColumns,
  shownColumns,
  toggleColumn,
  wishRows,
  type WishColumnId,
  type WishRow,
} from './wishlistTable'

/**
 * The wishlist as a table: every open wish on one screen, to compare.
 *
 * The cards are for living with a wish — its buttons, its cooling-off, its
 * envelope. This is for looking across them. It shows five columns until
 * this device asks for more (`WISH_COLUMNS`), and the actions stay pinned to
 * the right edge, so a wide table never scrolls them out of reach. The
 * wish's name opens it in full (`WishDetailsSheet`); the price opens it at
 * the price history. Each row has the card's own actions, from the same
 * handlers (`WishActions`).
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
  const chosen = useGuideStore((s) => s.wishTableColumns)
  const rows = wishRows(wishes, projects, fmt, owner)
  const byId = new Map(wishes.map((w) => [w.id, w]))
  const columns = shownColumns(chosen, !!owner)

  return (
    <div className="wish-table__wrap">
      <ColumnsMenu ownersShown={!!owner} />
      <div className="wish-table__scroll">
        <table className="wish-table">
          <thead>
            <tr>
              <th scope="col">Wish</th>
              {columns.map((c) => (
                <th key={c.id} scope="col" className={c.numeric ? 'wish-table__num' : undefined}>
                  {c.label}
                </th>
              ))}
              {/* Named by aria-label: a visually hidden span is positioned
                  outside the scroll box and widened the page. */}
              <th scope="col" aria-label="Actions" className="wish-table__actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const wish = byId.get(row.id)!
              const act = actionsFor(wish)
              return (
                <tr key={row.id}>
                  <th scope="row" className="wish-table__name">
                    <button type="button" className="wish-table__open" onClick={() => act.onOpen()}>
                      {row.pinned && (
                        <Star size={11} className="wish-table__pin" aria-label="Top priority" />
                      )}
                      {row.name}
                    </button>
                    {row.project && <span className="wish-table__project">{row.project}</span>}
                  </th>
                  {columns.map((c) => (
                    <td key={c.id} className={cellClass(c.id, row, c.numeric)}>
                      <Cell id={c.id} row={row} wish={wish} act={act} />
                    </td>
                  ))}
                  <td className="wish-table__actions">
                    <RowActions wish={wish} act={act} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function cellClass(id: WishColumnId, row: WishRow, numeric?: boolean): string | undefined {
  const names = [
    numeric ? 'wish-table__num tabular' : null,
    id === 'reach' && row.reachNow ? 'wish-table__now' : null,
    id === 'why' ? 'wish-table__why' : null,
  ].filter(Boolean)
  return names.length ? names.join(' ') : undefined
}

/** One cell, by column. The one place a column's id becomes what it shows. */
function Cell({
  id,
  row,
  wish,
  act,
}: {
  id: WishColumnId
  row: WishRow
  wish: Wish
  act: WishActions
}) {
  switch (id) {
    case 'owner':
      return <>{row.owner}</>
    case 'cost':
      return <>{row.cost}</>
    case 'priceSeen':
      return row.priceSeen ? (
        <button
          type="button"
          className={`wish-table__price ${row.priceSeen.below ? 'wish-table__now' : ''}`}
          onClick={() => act.onOpen('history')}
          aria-label={`Price history of ${wish.name}: ${row.priceSeen.price} on ${row.priceSeen.on}`}
        >
          {row.priceSeen.price} <span className="wish-table__seen-on">{row.priceSeen.on}</span>
        </button>
      ) : (
        <button
          type="button"
          className="wish-table__price wish-table__price--add"
          onClick={() => act.onOpen('add')}
          aria-label={`Add a price for ${wish.name}`}
        >
          Add a price
        </button>
      )
    case 'reach':
      return <>{row.reach}</>
    case 'envelope':
      return <>{row.envelope}</>
    case 'cooling':
      return <>{row.coolingUntil ?? '—'}</>
    case 'why':
      return <>{row.why ?? '—'}</>
    case 'added':
      return <>{row.added}</>
  }
}

/** Which columns this device shows beyond the name, ticked on and off. */
function ColumnsMenu({ ownersShown }: { ownersShown: boolean }) {
  const chosen = useGuideStore((s) => s.wishTableColumns)
  const setChosen = useGuideStore((s) => s.setWishTableColumns)
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDetailsElement>(null)
  useOutsideDismiss(open, [menuRef], (by) => {
    setOpen(false)
    if (by === 'escape') menuRef.current?.querySelector('summary')?.focus()
  })
  const shown = new Set(shownColumns(chosen, ownersShown).map((c) => c.id))
  return (
    <div className="wish-table__toolbar">
      <details
        ref={menuRef}
        className="wish-table__columns"
        open={open}
        onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="wish-table__columns-button">
          <Columns3 size={13} aria-hidden /> Columns
        </summary>
        <fieldset className="wish-table__columns-list">
          <legend>Show columns</legend>
          <label>
            <input type="checkbox" checked disabled /> Wish
          </label>
          {offeredColumns(ownersShown).map((c) => (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={shown.has(c.id)}
                onChange={() => setChosen(toggleColumn(chosen, c.id))}
              />{' '}
              {c.label}
            </label>
          ))}
          <button
            type="button"
            className="guide-link-button"
            onClick={() => setChosen(null)}
            disabled={chosen === null}
          >
            Back to the defaults
          </button>
        </fieldset>
      </details>
    </div>
  )
}

interface RowAction {
  key: string
  icon: LucideIcon
  word: string
  label: string
  title: string
  onClick: () => void
  disabled?: boolean
  className?: string
  danger?: boolean
}

/** A row's actions, worded as the card words them: the one list both the
 *  buttons and the ⋯ menu are drawn from. */
function rowActions(wish: Wish, act: WishActions): RowAction[] {
  const pinFull = !wish.is_priority && act.priorityFull
  return [
    {
      key: 'done',
      icon: Check,
      word: 'Done',
      label: `Mark ${wish.name} done`,
      title: wish.cooling ? 'Still cooling off — but it is your call' : 'Bought it, or did it',
      onClick: act.onDone,
      // Quiet while it cools, as on the card: the friction is the feature.
      className: wish.cooling ? 'wish-table__act--quiet' : undefined,
    },
    {
      key: 'pin',
      icon: wish.is_priority ? StarOff : Star,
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
      icon: Pencil,
      word: 'Edit',
      label: `Edit ${wish.name}`,
      title: 'Edit',
      onClick: act.onEdit,
    },
    {
      key: 'drop',
      icon: X,
      word: 'Drop — decided against it',
      label: `Drop ${wish.name}`,
      title: 'Decided against it — kept in your history as resisted',
      onClick: act.onDrop,
    },
    {
      key: 'delete',
      icon: Trash2,
      word: 'Delete entirely',
      label: `Delete ${wish.name}`,
      title: 'Remove it entirely, including from your history',
      onClick: act.onDelete,
      danger: true,
    },
  ]
}

/** Shown as buttons on a wide screen. Drop and Delete end a wish and wait
 *  behind ⋯; on a phone everything does, so the pinned column stays narrow
 *  enough to leave the wish's name room. */
const AS_BUTTONS = new Set(['done', 'pin', 'edit'])

function RowActions({ wish, act }: { wish: Wish; act: WishActions }) {
  const isMobile = useIsMobile()
  const moreRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const all = rowActions(wish, act)
  const buttons = isMobile ? [] : all.filter((a) => AS_BUTTONS.has(a.key))
  const inMenu = isMobile ? all : all.filter((a) => !AS_BUTTONS.has(a.key))
  return (
    <>
      {buttons.map((b) => (
        <button
          key={b.key}
          type="button"
          className={`wish-table__act ${b.className ?? ''}`}
          onClick={b.onClick}
          disabled={b.disabled}
          aria-label={b.label}
          title={b.title}
        >
          <b.icon size={14} />
          {/* Words on a touch screen, where a title never shows. */}
          <span className="wish-table__act-word" aria-hidden>
            {b.word}
          </span>
        </button>
      ))}
      <button
        ref={moreRef}
        type="button"
        className="wish-table__act wish-table__act--more"
        onClick={() => setMenuOpen(true)}
        aria-label={`More actions for ${wish.name}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={isMobile ? 'Actions' : 'Drop or delete'}
      >
        <MoreHorizontal size={16} />
      </button>
      {menuOpen && (
        <ContextMenu
          items={inMenu.map((a) => ({
            id: a.key,
            label: a.word,
            icon: a.icon,
            disabled: a.disabled,
            danger: a.danger,
          }))}
          anchor={moreRef}
          alignRight
          onClose={() => setMenuOpen(false)}
          onSelect={(id) => {
            setMenuOpen(false)
            all.find((a) => a.key === id)?.onClick()
          }}
        />
      )}
    </>
  )
}
