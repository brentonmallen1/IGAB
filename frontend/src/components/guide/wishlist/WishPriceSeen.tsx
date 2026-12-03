import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import { useCheckWishPrice, usePageSnapshotPicture, type Wish } from '../../../api/wishlist'
import { useFormatters } from '../../../hooks/useFormatters'
import { useAppStore } from '../../../stores/appStore'
import type { DetailsAt } from './WishDetailsSheet'
import { belowCost, changeText, priceText, readingSaid } from './priceSeenCopy'

/** A kept picture of a page, or a quiet placeholder while it loads. */
export function Picture({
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
 * The wish's latest price on its card: what its page said, or a price
 * someone entered, which way it moved, a picture of the page when one was
 * kept, and a way to read the page again now when it has one. The history
 * itself is in the details sheet (`WishDetailsSheet`), one place for it.
 */
export function WishPriceSeen({ wish, onOpen }: { wish: Wish; onOpen: (at?: DetailsAt) => void }) {
  const budgetId = useAppStore((s) => s.currentBudgetId) ?? ''
  const fmt = useFormatters()
  const check = useCheckWishPrice(budgetId)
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
          onClick={() => onOpen('history')}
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
              <span className="wish-price__muted">seen {said.on}</span>
            </div>
            <div className="wish-price__muted">
              {change && <>{change} · </>}
              <button
                type="button"
                className="guide-link-button wish-price__link"
                onClick={() => onOpen('history')}
              >
                Price history ({seen.readings})
              </button>
            </div>
          </>
        ) : (
          <span className="wish-price__muted">
            {wish.url ? 'No price read from its page yet. ' : 'No price yet. '}
            <button
              type="button"
              className="guide-link-button wish-price__link"
              onClick={() => onOpen('add')}
              aria-label={`Add a price for ${wish.name}`}
            >
              Add a price
            </button>
          </span>
        )}
      </div>
      {wish.url && (
        <button
          type="button"
          className="wish-price__check"
          onClick={() => void checkNow()}
          disabled={check.isPending}
          aria-label={`Check the price of ${wish.name} now`}
        >
          {check.isPending ? 'Checking…' : 'Check now'}
        </button>
      )}
    </div>
  )
}
