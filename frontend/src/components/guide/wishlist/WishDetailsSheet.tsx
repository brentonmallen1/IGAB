import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts'
import { apiErrorMessage } from '../../../api/client'
import {
  useAddWishPrice,
  useCheckWishPrice,
  usePageSnapshotPicture,
  useRemoveWishPrice,
  useWishReadings,
  type Wish,
  type WishlistProject,
} from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useMoneyAxis } from '../../../hooks/useMoneyAxis'
import { useAppStore } from '../../../stores/appStore'
import { today } from '../../../utils/dates'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { SideDrawer } from '../../common/SideDrawer/SideDrawer'
import { Picture } from './WishPriceSeen'
import { confirmAsync } from '../../../stores/confirmStore'
import { hostOf } from '../../../utils/hostOf'
import { priceText, readingDay, readingSaid, seenDay } from './priceSeenCopy'
import { canRemove, checkHandPrice, pricePoints, readingFrom, type PricePoint } from './wishDetails'
import { wishRows } from './wishlistTable'

/** Where the sheet opens: at the top, at the price history, or at the form
 *  for adding a price. */
export type DetailsAt = 'top' | 'history' | 'add'

interface Props {
  wish: Wish
  projects: WishlistProject[]
  /** Whose it is, in words; left out on a budget of one. */
  owner?: (wish: Wish) => string
  at?: DetailsAt
  /** The served `max_price_note`: how long "where it was seen" may be. */
  maxNote: number
  onEdit: () => void
  onClose: () => void
}

/**
 * One wish in full, opened from its name in the table or its price on a
 * card: what it costs, the latest price seen, how close it is, and its whole
 * price history — what its page said and prices entered by hand — with a way
 * to add one. A side panel on a desktop, a full sheet on a phone, like the
 * register's attachments.
 */
export function WishDetailsSheet(props: Props) {
  const isMobile = useIsMobile()
  const { wish, onClose } = props
  if (isMobile) {
    return (
      <BottomSheet open onClose={onClose} title={wish.name} height="full" historyKey="wish-details">
        <WishDetails {...props} />
      </BottomSheet>
    )
  }
  return (
    <SideDrawer title={wish.name} onClose={onClose} historyKey="wish-details" wide>
      <WishDetails {...props} />
    </SideDrawer>
  )
}

function WishDetails({ wish, projects, owner, at = 'top', maxNote, onEdit }: Props) {
  const budgetId = useAppStore((s) => s.currentBudgetId) ?? ''
  const fmt = useFormatters()
  const { data: readings, isLoading } = useWishReadings(budgetId, wish.id)
  const check = useCheckWishPrice(budgetId)
  const remove = useRemoveWishPrice(budgetId)
  const [picked, setPicked] = useState<string | null>(null)
  const historyRef = useRef<HTMLElement>(null)
  const priceRef = useRef<HTMLInputElement>(null)
  const [row] = wishRows([wish], projects, fmt, owner)

  // Arriving at the price history or the form, not the top: once, on open.
  useEffect(() => {
    if (at === 'history') historyRef.current?.scrollIntoView?.({ block: 'start' })
    if (at === 'add') priceRef.current?.focus()
  }, [at])

  const meta = [
    row.project,
    row.envelope !== '—' ? row.envelope : null,
    `added ${row.added}${row.owner ? ` · ${row.owner}` : ''}`,
  ].filter(Boolean)
  const seen = wish.price_seen ? priceText(wish.price_seen, fmt) : null
  const points = pricePoints(readings ?? [], fmt.settings.currencyCode)
  const shown = readings?.find((r) => r.id === picked && r.has_screenshot) ?? null
  const { data: pictureSrc } = usePageSnapshotPicture(budgetId, shown ? shown.id : null)

  async function checkNow() {
    try {
      toast.success(readingSaid(await check.mutateAsync(wish.id), fmt))
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not read the page'))
    }
  }

  async function removePrice(id: string, said: string) {
    // Asked first: a removed price is gone, with nothing to bring it back.
    const ok = await confirmAsync({
      title: 'Remove this price?',
      message: `${said} will be taken out of ${wish.name}'s price history.`,
      confirmLabel: 'Remove',
      destructive: true,
    })
    if (!ok) return
    try {
      await remove.mutateAsync({ wishId: wish.id, readingId: id })
      toast.success('Price removed')
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not remove the price'))
    }
  }

  return (
    <div className="wish-details">
      <div className="wish-details__head">
        <p className="wish-details__meta">{meta.join(' · ')}</p>
        <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onEdit}>
          Edit
        </button>
      </div>

      <dl className="wish-details__figures">
        <div>
          <dt>Cost</dt>
          <dd className="tabular">{row.cost}</dd>
        </div>
        <div>
          <dt>Latest price</dt>
          <dd className={`tabular ${row.priceSeen?.below ? 'wish-table__now' : ''}`}>
            {seen ? seen.price : '—'}
          </dd>
        </div>
        <div>
          <dt>Within reach</dt>
          <dd className={row.reachNow ? 'wish-table__now' : undefined}>{row.reach}</dd>
        </div>
      </dl>

      <section ref={historyRef} className="wish-details__history" aria-label="Price history">
        <div className="wish-details__section-head">
          <h3>Price history</h3>
          {wish.url && (
            <button
              type="button"
              className="dialog-btn dialog-btn--secondary"
              onClick={() => void checkNow()}
              disabled={check.isPending}
            >
              {check.isPending ? 'Checking…' : 'Check the page now'}
            </button>
          )}
        </div>
        {isLoading ? (
          <p className="wish-price__muted">Loading…</p>
        ) : !readings?.length ? (
          <p className="wish-price__muted">
            No prices yet.{' '}
            {wish.url ? 'Check the page, or add one you saw.' : 'Add one you saw below.'}
          </p>
        ) : (
          <>
            {points.length > 1 && <PriceChart points={points} cost={wish.cost} />}
            {points.length > 1 && (
              <p className="wish-price__muted">
                Filled: read from the page. Hollow: entered by hand. Dashed: what it was costed at.
              </p>
            )}
            <table className="wish-details__table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col" className="wish-table__num">
                    Price
                  </th>
                  <th scope="col">From</th>
                  <th scope="col" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {readings.map((r) => (
                  <tr key={r.id}>
                    <td>{fmt.formatDate(readingDay(r))}</td>
                    <td className="wish-table__num tabular">
                      {r.price === null ? '—' : fmt.formatMoneyIn(r.price, r.currency)}
                    </td>
                    <td>{readingFrom(r)}</td>
                    <td className="wish-details__row-act">
                      {canRemove(r) ? (
                        <button
                          type="button"
                          className="guide-link-button wish-details__remove"
                          onClick={() =>
                            void removePrice(
                              r.id,
                              `${r.price === null ? 'The price' : fmt.formatMoneyIn(r.price, r.currency)} on ${fmt.formatDate(readingDay(r))}`
                            )
                          }
                          disabled={remove.isPending}
                          aria-label={`Remove the price from ${fmt.formatDate(readingDay(r))}`}
                        >
                          Remove
                        </button>
                      ) : r.has_screenshot ? (
                        <button
                          type="button"
                          className="guide-link-button wish-details__link"
                          onClick={() => setPicked(r.id)}
                          aria-pressed={shown?.id === r.id}
                        >
                          Picture
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown && (
              <figure className="wish-details__picture">
                <figcaption>
                  <span>
                    {shown.final_url ? `${hostOf(shown.final_url)} · ` : ''}
                    {fmt.formatDateTime(shown.seen_at)}
                  </span>
                  {pictureSrc && (
                    <a href={pictureSrc} target="_blank" rel="noreferrer">
                      Open full size
                    </a>
                  )}
                </figcaption>
                <Picture
                  budgetId={budgetId}
                  snapshotId={shown.id}
                  alt={`The page for ${wish.name} as it looked then`}
                />
              </figure>
            )}
          </>
        )}
      </section>

      <AddPrice wish={wish} budgetId={budgetId} priceRef={priceRef} maxNote={maxNote} />
    </div>
  )
}

/** A dot per reading: filled for a page's, hollow for one entered by hand. */
function Dot(props: { cx?: number; cy?: number; payload?: PricePoint }) {
  const { cx, cy, payload } = props
  if (cx === undefined || cy === undefined) return null
  return (
    <circle
      cx={cx}
      cy={cy}
      r={3.5}
      stroke="var(--color-accent)"
      strokeWidth={2}
      fill={payload?.hand ? 'var(--surface-overlay)' : 'var(--color-accent)'}
    />
  )
}

function PriceChart({ points, cost }: { points: PricePoint[]; cost: number }) {
  const fmt = useFormatters()
  const moneyAxis = useMoneyAxis()
  return (
    <div className="wish-details__chart" role="img" aria-label={chartLabel(points, fmt)}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border-color)" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={['dataMin', 'dataMax']}
            tickFormatter={(t: number) => fmt.formatDate(seenDay(new Date(t).toISOString()))}
            tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
          />
          <YAxis
            {...moneyAxis}
            domain={['auto', 'auto']}
            tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
          />
          {cost > 0 && <ReferenceLine y={cost} stroke="var(--text-muted)" strokeDasharray="4 4" />}
          <Line
            type="linear"
            dataKey="price"
            stroke="var(--color-accent)"
            strokeWidth={2}
            dot={<Dot />}
            activeDot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

function chartLabel(points: PricePoint[], fmt: ReturnType<typeof useFormatters>): string {
  const first = points[0]
  const last = points[points.length - 1]
  return `Price over time: ${fmt.formatMoney(first.price)} on ${fmt.formatDate(first.day)}, ${fmt.formatMoney(last.price)} on ${fmt.formatDate(last.day)}`
}

function AddPrice({
  wish,
  budgetId,
  priceRef,
  maxNote,
}: {
  wish: Wish
  budgetId: string
  priceRef: React.RefObject<HTMLInputElement | null>
  maxNote: number
}) {
  const add = useAddWishPrice(budgetId)
  const [price, setPrice] = useState('')
  const [day, setDay] = useState(today())
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const checked = checkHandPrice({ price, day, note }, today(), maxNote)
    if (!checked.ok) {
      setError(checked.error)
      return
    }
    setError(null)
    try {
      await add.mutateAsync({ wishId: wish.id, body: checked.body })
      setPrice('')
      setNote('')
      toast.success('Price added')
    } catch (err) {
      setError(apiErrorMessage(err, 'Could not add the price'))
    }
  }

  return (
    <form className="dialog-form wish-details__add" onSubmit={(e) => void submit(e)} noValidate>
      <h3>Add a price</h3>
      <div className="wish-details__add-fields">
        <label className="dialog-form__field">
          <span>Date</span>
          <input type="date" value={day} max={today()} onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="dialog-form__field">
          <span>Price</span>
          <input
            ref={priceRef}
            type="text"
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder="0.00"
          />
        </label>
        <label className="dialog-form__field wish-details__where">
          <span>Where (optional)</span>
          <input
            type="text"
            value={note}
            maxLength={maxNote}
            onChange={(e) => setNote(e.target.value)}
            placeholder="In store, a flyer, another site"
          />
        </label>
      </div>
      {error && (
        <p className="dialog-form__error" role="alert">
          {error}
        </p>
      )}
      <div>
        <button type="submit" className="dialog-btn dialog-btn--primary" disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add'}
        </button>
      </div>
    </form>
  )
}
