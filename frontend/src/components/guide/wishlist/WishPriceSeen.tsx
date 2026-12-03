import { useState } from 'react'
import { hostOf } from '../../../utils/hostOf'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  useCheckWishPrice,
  usePageSnapshotPicture,
  useWishReadings,
  type Wish,
} from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { useAppStore } from '../../../stores/appStore'
import { GuideDialog } from '../GuideDialog'
import {
  SOURCE_LABEL,
  VIA_LABEL,
  belowCost,
  changeText,
  priceText,
  readingSaid,
  seenDay,
} from './priceSeenCopy'

/** A kept picture of a page, or a quiet placeholder while it loads. */
function Picture({
  budgetId,
  snapshotId,
  alt,
}: {
  budgetId: string
  snapshotId: string
  alt: string
}) {
  const { data: src } = usePageSnapshotPicture(budgetId, snapshotId)
  return src ? <img src={src} alt={alt} /> : <span className="wish-price__placeholder" />
}

/**
 * What the wish's page said when someone read it, on the card: the latest
 * price, which way it moved, a picture of the page when one was kept, and a
 * way to read it again now. Only for a wish with a link.
 */
export function WishPriceSeen({ wish }: { wish: Wish }) {
  const budgetId = useAppStore((s) => s.currentBudgetId) ?? ''
  const fmt = useFormatters()
  const check = useCheckWishPrice(budgetId)
  const [historyOpen, setHistoryOpen] = useState(false)
  const seen = wish.price_seen

  async function checkNow() {
    try {
      const reading = await check.mutateAsync(wish.id)
      toast.success(readingSaid(reading, fmt))
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not read the page'))
    }
  }

  const said = seen ? priceText(seen, fmt) : null
  const change = seen ? changeText(seen, fmt) : null
  return (
    <div className="wish-price">
      {seen?.has_screenshot && (
        <button
          type="button"
          className="wish-price__thumb"
          onClick={() => setHistoryOpen(true)}
          aria-label={`Picture of the page for ${wish.name}, ${said?.on}`}
        >
          <Picture budgetId={budgetId} snapshotId={seen.snapshot_id} alt="" />
        </button>
      )}
      <div className="wish-price__text">
        {seen && said ? (
          <>
            <div>
              <span
                className={`wish-price__price tabular ${belowCost(seen, wish.cost, fmt.settings.currencyCode) ? 'wish-price__price--below' : ''}`}
              >
                {said.price}
              </span>{' '}
              <span className="wish-price__muted">on the page, {said.on}</span>
            </div>
            <div className="wish-price__muted">
              {change && <>{change} · </>}
              <button
                type="button"
                className="guide-link-button"
                onClick={() => setHistoryOpen(true)}
              >
                History ({seen.readings})
              </button>
            </div>
          </>
        ) : (
          <span className="wish-price__muted">No price read from its page yet.</span>
        )}
      </div>
      <button
        type="button"
        className="wish-price__check"
        onClick={() => void checkNow()}
        disabled={check.isPending}
        aria-label={`Check the price of ${wish.name} now`}
      >
        {check.isPending ? 'Checking…' : 'Check now'}
      </button>
      {historyOpen && (
        <PriceHistoryDialog budgetId={budgetId} wish={wish} onClose={() => setHistoryOpen(false)} />
      )}
    </div>
  )
}

/** Every kept reading of the wish's page, with the picture of the one picked. */
function PriceHistoryDialog({
  budgetId,
  wish,
  onClose,
}: {
  budgetId: string
  wish: Wish
  onClose: () => void
}) {
  const fmt = useFormatters()
  const { data: readings, isLoading } = useWishReadings(budgetId, wish.id)
  const [picked, setPicked] = useState<string | null>(null)
  const shown =
    readings?.find((r) => r.id === picked) ?? readings?.find((r) => r.has_screenshot) ?? null
  const { data: src } = usePageSnapshotPicture(budgetId, shown?.has_screenshot ? shown.id : null)

  return (
    <GuideDialog
      title={`Price seen · ${wish.name}`}
      onClose={onClose}
      historyKey="wishlist-price-history"
      footer={
        <div className="dialog-actions">
          <span className="wish-price__muted">
            Only what this household’s own readings of the page saw — not a price history from
            anywhere else.
          </span>
          <div className="dialog-actions__end">
            <button type="button" className="dialog-btn dialog-btn--secondary" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
      }
    >
      <div className="dialog__body wish-price-history">
        {isLoading ? (
          <p className="wish-price__muted">Loading…</p>
        ) : !readings?.length ? (
          <p className="wish-price__muted">The page has not been read yet.</p>
        ) : (
          <>
            <table className="wish-price-history__table">
              <thead>
                <tr>
                  <th scope="col">Seen</th>
                  <th scope="col" className="wish-table__num">
                    Price
                  </th>
                  <th scope="col">How</th>
                  <th scope="col">From</th>
                  <th scope="col">
                    <span className="sr-only">Picture</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {readings.map((r) => (
                  <tr key={r.id} aria-selected={shown?.id === r.id}>
                    <td>{fmt.formatDate(seenDay(r.seen_at))}</td>
                    <td className="wish-table__num tabular">
                      {r.price === null ? '—' : fmt.formatMoneyIn(r.price, r.currency)}
                    </td>
                    <td>{VIA_LABEL[r.via] ?? r.via}</td>
                    <td>{SOURCE_LABEL[r.source] ?? r.source}</td>
                    <td>
                      {r.has_screenshot ? (
                        <button
                          type="button"
                          className="guide-link-button"
                          onClick={() => setPicked(r.id)}
                        >
                          Picture
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown?.has_screenshot && (
              <figure className="wish-price-history__picture">
                <figcaption>
                  <span>
                    {hostOf(shown.final_url)} · {fmt.formatDateTime(shown.seen_at)}
                  </span>
                  {src && (
                    <a href={src} target="_blank" rel="noreferrer">
                      Open full size
                    </a>
                  )}
                </figcaption>
                {src ? (
                  <img src={src} alt={`The page for ${wish.name} as it looked then`} />
                ) : (
                  <span className="wish-price__placeholder" />
                )}
              </figure>
            )}
          </>
        )}
      </div>
    </GuideDialog>
  )
}
