import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useBudgetMembers } from '../../api/budgetMembers'
import { usePutBack, useWishlist, type Wish } from '../../api/wishlist'
import { Surface } from '../../components/common/Surface'
import { Banner, Button, PageHeader } from '../../components/ui'
import { FigureTile } from '../../components/wishlist/FigureTile'
import { PhoneWishList } from '../../components/wishlist/PhoneWishList'
import { WishGroups } from '../../components/wishlist/WishGroups'
import { WISHLIST_REPORT_HREF, WishHistory } from '../../components/wishlist/WishHistory'
import { PhoneWishlistToolbar, WishlistToolbar } from '../../components/wishlist/WishlistToolbar'
import {
  boughtFigure,
  notSpentFigure,
  phoneSummary,
  summaryLine,
  windowLabel,
} from '../../components/wishlist/wishCopy'
import { csvFilename, csvRows } from '../../components/wishlist/wishlistCsv'
import {
  filterWishes,
  groupWishes,
  phoneList,
  priorityFirst,
  recentlyEnded,
  segmentCounts,
  sumPrices,
  type WishSegment,
} from '../../components/wishlist/wishlistView'
import {
  EVERYONE,
  effectiveOwner,
  ownerFilters,
  ownerLabel,
} from '../../components/wishlist/wishOwner'
import { useFormatters } from '../../hooks/useFormatters'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { useAppStore } from '../../stores/appStore'
import { useWishlistStore } from '../../stores/wishlistStore'
import { today } from '../../utils/dates'
import { exportCsv } from '../../utils/exportFile'
import { linkedWishId } from '../../utils/wishLink'
import { useUndoToast } from '../../utils/toastUndo'

/**
 * The wishlist: things wanted, each waiting out a cool-off before it is
 * bought or let go. It curbs impulse spending and is not part of the budget.
 *
 * Wanted shows the list as cards or a table, grouped and filtered; Bought and
 * Let go show what the wait did (the served figures) and the items that
 * ended each way. On a phone the list is one compact column (the Phone
 * board). Everything counted here is served; this page only filters, groups
 * and words it.
 *
 * `?wish=<id>` (a link from a card, search, chat or the activity log) names
 * one item: the page opens on that item's list and marks it.
 */
export function WishlistPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const isMobile = useIsMobile()
  const [params] = useSearchParams()
  const currentId = linkedWishId(params)
  const { data, isLoading, isError, refetch } = useWishlist(budgetId)
  const { data: members = [] } = useBudgetMembers(budgetId)
  const { formatMoney, formatDate, formatDayMonth } = useFormatters()
  const store = useWishlistStore()
  const { setSegment } = store
  const [query, setQuery] = useState('')
  const putBack = usePutBack(budgetId ?? '')
  const notify = useUndoToast()

  const items = useMemo(() => data?.items ?? [], [data])
  // A link to a bought or let-go item opens the list it is on — once per
  // link, so a refetch never pulls the reader back after they move on.
  const namedStatus = items.find((w) => w.id === currentId)?.status
  const followed = useRef<string | null>(null)
  useEffect(() => {
    if (!currentId || !namedStatus || followed.current === currentId) return
    followed.current = currentId
    setSegment(namedStatus)
  }, [currentId, namedStatus, setSegment])

  const ownerName = useCallback((id: string | null) => ownerLabel(id, members), [members])
  const whose = effectiveOwner(store.whose, members)
  const ctx = useMemo(() => ({ tags: data?.tags ?? [], ownerName }), [data, ownerName])

  const wanted = items.filter((w) => w.status === 'wanted')
  const counts = segmentCounts(items)
  const segment = store.segment

  const shownWanted = priorityFirst(
    filterWishes(wanted, { query, whose, priorityOnly: store.priorityOnly })
  )
  // On a phone the chips are the only filter; a whose chosen on a desktop
  // would hide items with nothing on screen to say so.
  const phoneGroups = phoneList(
    filterWishes(wanted, { query, whose: EVERYONE, priorityOnly: false }),
    store.phoneView,
    ctx
  )
  const ended = (s: WishSegment) => items.filter((w) => w.status === s)
  const shownEnded =
    segment === 'wanted'
      ? []
      : recentlyEnded(filterWishes(ended(segment), { query, whose: EVERYONE, priorityOnly: false }))
  const shown = segment === 'wanted' ? shownWanted : shownEnded

  const onExport = shown.length
    ? () => exportCsv(csvFilename(segment), csvRows(shown, segment, ctx))
    : null

  const onPutBack = (wish: Wish) =>
    putBack.mutate(wish.id, {
      onSuccess: () => notify(`${wish.name} is back on the list`, 'latest'),
    })

  const clearFilters = () => {
    setQuery('')
    store.setPriorityOnly(false)
    store.setWhose(EVERYONE)
  }

  const ready = data && data.enabled
  const figures = data?.figures
  const bought = figures && boughtFigure(figures)
  const notSpent = figures && notSpentFigure(figures, formatMoney)

  return (
    <>
      <PageHeader
        title="Wishlist"
        meta={isMobile && ready ? phoneSummary(wanted) : undefined}
        subtitle={
          !isMobile && ready ? summaryLine(wanted, sumPrices(wanted), formatMoney) : undefined
        }
      >
        {/* The page's figures at a glance; Bought and Let go show them in
            full, so the header does not repeat them there. */}
        {!isMobile && ready && segment === 'wanted' && bought && notSpent && (
          <div className="flex flex-wrap items-end gap-sm pt-xs">
            <FigureTile value={bought.value} label={bought.label} />
            <FigureTile value={notSpent.value} label={notSpent.label} />
            <Button variant="link" asChild className="ms-xs">
              <Link to={WISHLIST_REPORT_HREF}>See the report</Link>
            </Button>
          </div>
        )}
      </PageHeader>
      {ready &&
        (isMobile ? (
          <PhoneWishlistToolbar
            counts={counts}
            segment={segment}
            onSegment={store.setSegment}
            query={query}
            onQuery={setQuery}
            phoneView={store.phoneView}
            onPhoneView={store.setPhoneView}
          />
        ) : (
          <WishlistToolbar
            counts={counts}
            segment={segment}
            onSegment={store.setSegment}
            query={query}
            onQuery={setQuery}
            view={store.view}
            onView={store.setView}
            priorityOnly={store.priorityOnly}
            onPriorityOnly={store.setPriorityOnly}
            whose={whose}
            whoseOptions={ownerFilters(members)}
            onWhose={store.setWhose}
            groupBy={store.groupBy}
            onGroupBy={store.setGroupBy}
            onExport={onExport}
          />
        ))}
      <div className="flex flex-col gap-md px-lg py-md phone:px-md">
        {isLoading ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            Loading the wishlist…
          </p>
        ) : isError || !data ? (
          // A failed fetch must never read as an empty list.
          <Banner
            tone="negative"
            title="The wishlist did not load"
            actions={
              <Button size="sm" onClick={() => refetch()}>
                Try again
              </Button>
            }
          >
            Nothing on it has changed; it could not be read just now.
          </Banner>
        ) : !data.enabled ? (
          <Banner tone="info" title="The wishlist is off">
            Turn it on under Settings › Guide.
          </Banner>
        ) : segment !== 'wanted' ? (
          <WishHistory
            segment={segment}
            items={shownEnded}
            anyEver={counts[segment] > 0}
            figures={data.figures}
            windowLabel={windowLabel(data.figures.range, today(), formatDayMonth)}
            coolingDays={data.settings.cooling_days}
            ownerName={ownerName}
            money={formatMoney}
            formatDate={formatDate}
            onPutBack={onPutBack}
            puttingBack={putBack.isPending ? (putBack.variables ?? null) : null}
            compact={isMobile}
          />
        ) : wanted.length === 0 ? (
          <EmptyNote>
            Nothing on the list. Something you want goes here to wait out a cool-off, so you decide
            about it later rather than in the moment.
          </EmptyNote>
        ) : (isMobile ? phoneGroups : shownWanted).length === 0 ? (
          <EmptyNote
            action={
              <Button size="sm" onClick={clearFilters}>
                Clear the search and filters
              </Button>
            }
          >
            Nothing on the list matches.
          </EmptyNote>
        ) : isMobile ? (
          <PhoneWishList groups={phoneGroups} money={formatMoney} />
        ) : (
          <WishGroups
            groups={groupWishes(shownWanted, store.groupBy, ctx)}
            view={store.view}
            ownerName={ownerName}
            currentId={currentId}
            money={formatMoney}
          />
        )}
      </div>
    </>
  )
}

function EmptyNote({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Surface className="flex flex-wrap items-center justify-between gap-sm px-lg py-md">
      <p className="m-0 text-sm text-fg-secondary">{children}</p>
      {action}
    </Surface>
  )
}
