import { useSearchParams } from 'react-router-dom'
import { useWishlist } from '../../api/wishlist'
import { Surface } from '../../components/common/Surface'
import { Banner, Button, PageHeader } from '../../components/ui'
import { WishlistList } from '../../components/wishlist/WishlistList'
import { useAppStore } from '../../stores/appStore'

/**
 * The wishlist: things wanted, each waiting out a cool-off before it is
 * bought or let go. The page is bare while the redesign is built on it — it
 * lists the wanted items and nothing else yet.
 *
 * `?wish=<id>` (a link from search, chat or the activity log) loads the page
 * as usual and marks that item.
 */
export function WishlistPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const [params] = useSearchParams()
  const { data, isLoading, isError, refetch } = useWishlist(budgetId)

  const wanted = data?.items.filter((w) => w.status === 'wanted') ?? []

  return (
    <main className="flex flex-col gap-md">
      <PageHeader title="Wishlist" />
      <div className="flex flex-col gap-md px-md pb-lg">
        {isLoading ? (
          <p className="text-sm text-fg-muted">Loading…</p>
        ) : isError ? (
          <Banner
            tone="negative"
            title="The wishlist did not load"
            actions={
              <Button size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            }
          />
        ) : data && !data.enabled ? (
          <Banner tone="info" title="The wishlist is off">
            Turn it on under Settings › Guide.
          </Banner>
        ) : (
          <Surface title="Wanted">
            {wanted.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">Nothing on the list.</p>
            ) : (
              <WishlistList items={wanted} currentId={params.get('wish')} />
            )}
          </Surface>
        )}
      </div>
    </main>
  )
}
