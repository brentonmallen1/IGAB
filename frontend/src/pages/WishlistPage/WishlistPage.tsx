import { ChartColumn, CircleSlash, Hourglass, Plus, ShoppingBag, Tag, Tags } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import toast from 'react-hot-toast'
import { Link, useSearchParams } from 'react-router-dom'
import { useBudgetMembers, type BudgetMember } from '../../api/budgetMembers'
import { usePutBack, useWishlist, type Wish, type Wishlist } from '../../api/wishlist'
import { Surface } from '../../components/common/Surface'
import { Banner, Button, Facts, PageHeader } from '../../components/ui'
import { BoughtDialog } from '../../components/wishlist/BoughtDialog'
import { ItemDetail } from '../../components/wishlist/ItemDetail'
import { ItemForm } from '../../components/wishlist/ItemForm'
import { LetGoDialog } from '../../components/wishlist/LetGoDialog'
import { PhoneWishList } from '../../components/wishlist/PhoneWishList'
import { TagsDialog } from '../../components/wishlist/TagsDialog'
import { WishGroups } from '../../components/wishlist/WishGroups'
import { WISHLIST_REPORT_HREF, WishHistory } from '../../components/wishlist/WishHistory'
import { PhoneWishlistToolbar, WishlistToolbar } from '../../components/wishlist/WishlistToolbar'
import {
  headerFacts,
  phoneSummary,
  type HeaderFactKey,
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
import { linkedWishId, withoutLinkedWish } from '../../utils/wishLink'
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
 * one item: the page opens on that item's list with the item's dialog open,
 * and takes the parameter off the address — the dialog's own history entry
 * is what Back closes, and a refetch never reopens it.
 *
 * One dialog at a time: the item's Edit, I bought it and Let it go swap it
 * for theirs, and Cancel swaps back.
 */
type ItemAction = 'edit' | 'bought' | 'let_go'

/** Each header figure's icon: what it counts, at a glance. */
const HEADER_ICONS: Record<HeaderFactKey, ReactNode> = {
  cooling: <Hourglass aria-hidden />,
  wanted: <Tag aria-hidden />,
  bought: <ShoppingBag aria-hidden />,
  not_spent: <CircleSlash aria-hidden />,
}

export function WishlistPage() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const isMobile = useIsMobile()
  const [params, setParams] = useSearchParams()
  const linkedId = linkedWishId(params)
  const { data, isLoading, isError, refetch } = useWishlist(budgetId)
  const { data: members = [] } = useBudgetMembers(budgetId)
  const [openId, setOpenId] = useState<string | null>(null)
  const [action, setAction] = useState<ItemAction | null>(null)
  const [adding, setAdding] = useState(false)
  const [managingTags, setManagingTags] = useState(false)
  const { formatMoney, formatDate, formatDayMonth } = useFormatters()
  const store = useWishlistStore()
  const { setSegment } = store
  const [query, setQuery] = useState('')
  const putBack = usePutBack(budgetId ?? '')
  const notify = useUndoToast()

  const items = useMemo(() => data?.items ?? [], [data])
  // A link to an item opens it, on the list it is on, once per link. The
  // dialog is adjusted during render (React's shape for state that follows
  // an incoming value); the segment, the toast and erasing the link live
  // outside this component's state, so they follow in an effect.
  const arrival = data ? linkedId : null
  const named = arrival ? items.find((w) => w.id === arrival) : undefined
  const [followed, setFollowed] = useState<string | null>(null)
  if (arrival !== followed) {
    setFollowed(arrival)
    if (named) {
      setOpenId(named.id)
      setAction(null)
    }
  }
  const handled = useRef<string | null>(null)
  const namedStatus = named?.status
  useEffect(() => {
    if (handled.current === arrival) return
    handled.current = arrival
    if (!arrival) return
    if (namedStatus) setSegment(namedStatus)
    else toast('That item is no longer on the wishlist')
    setParams(withoutLinkedWish(params), { replace: true })
  }, [arrival, namedStatus, params, setParams, setSegment])
  const openWish = items.find((w) => w.id === openId) ?? null
  const closeItem = () => {
    setOpenId(null)
    setAction(null)
  }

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

  return (
    <>
      <PageHeader
        title="Wishlist"
        meta={isMobile && ready && figures ? phoneSummary(figures.waiting) : undefined}
        actions={
          !ready ? undefined : isMobile ? (
            <>
              <Button variant="primary" onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Add item
              </Button>
              <Button onClick={() => setManagingTags(true)}>
                <Tags aria-hidden />
                Tags
              </Button>
            </>
          ) : (
            <>
              <Button asChild>
                <Link to={WISHLIST_REPORT_HREF}>
                  <ChartColumn aria-hidden />
                  Report
                </Link>
              </Button>
              <Button variant="primary" onClick={() => setAdding(true)}>
                <Plus aria-hidden />
                Add item
              </Button>
            </>
          )
        }
      >
        {/* The page's figures at a glance, as labelled values under the
            title: the same on every list, so switching lists never moves it. */}
        {!isMobile && ready && figures && (
          <Facts
            layout="strip"
            className="pt-sm pb-xs"
            items={headerFacts(figures, formatMoney).map((f) => ({
              ...f,
              icon: HEADER_ICONS[f.key],
            }))}
          />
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
            cardSize={store.cardSize}
            onCardSize={store.setCardSize}
            priorityOnly={store.priorityOnly}
            onPriorityOnly={store.setPriorityOnly}
            whose={whose}
            whoseOptions={ownerFilters(members)}
            onWhose={store.setWhose}
            groupBy={store.groupBy}
            onGroupBy={store.setGroupBy}
            onExport={onExport}
            onManageTags={() => setManagingTags(true)}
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
            cardSize={store.cardSize}
            ownerName={ownerName}
            currentId={openId}
            money={formatMoney}
          />
        )}
      </div>
      {ready && budgetId && adding && (
        <ItemForm
          budgetId={budgetId}
          wishlist={data}
          members={members}
          editing={null}
          onClose={() => setAdding(false)}
          onOpen={(id) => {
            setAdding(false)
            setOpenId(id)
            setAction(null)
          }}
        />
      )}
      {ready && budgetId && openWish && (
        <ItemDialogs
          budgetId={budgetId}
          wish={openWish}
          action={action}
          onAction={setAction}
          onClose={closeItem}
          onOpen={(id) => {
            setOpenId(id)
            setAction(null)
          }}
          onPutBack={() => onPutBack(openWish)}
          wishlist={data}
          members={members}
        />
      )}
      {ready && budgetId && managingTags && (
        <TagsDialog
          budgetId={budgetId}
          tags={data.tags}
          maxTag={data.limits.max_tag}
          onClose={() => setManagingTags(false)}
        />
      )}
    </>
  )
}

/** The one dialog open for an item: its own, or the one an action swapped
 *  in for it. Cancel in an action's dialog swaps back to the item's. */
function ItemDialogs({
  budgetId,
  wish,
  action,
  onAction,
  onClose,
  onOpen,
  onPutBack,
  wishlist,
  members,
}: {
  budgetId: string
  wish: Wish
  action: ItemAction | null
  onAction: (a: ItemAction | null) => void
  onClose: () => void
  onOpen: (id: string) => void
  onPutBack: () => void
  wishlist: Wishlist
  members: BudgetMember[]
}) {
  if (action === 'edit') {
    return (
      <ItemForm
        budgetId={budgetId}
        wishlist={wishlist}
        members={members}
        editing={wish}
        onClose={() => onAction(null)}
        onOpen={onOpen}
      />
    )
  }
  if (action === 'bought') {
    return (
      <BoughtDialog
        budgetId={budgetId}
        wish={wish}
        onClose={() => onAction(null)}
        onDone={onClose}
      />
    )
  }
  if (action === 'let_go') {
    return (
      <LetGoDialog
        budgetId={budgetId}
        wish={wish}
        limits={wishlist.limits}
        onClose={() => onAction(null)}
        onDone={onClose}
      />
    )
  }
  // Keyed by the item: a `?wish=` arriving while one is open is another
  // item, and none of this one's edits in progress may carry over to it.
  return (
    <ItemDetail
      key={wish.id}
      budgetId={budgetId}
      wish={wish}
      wishlist={wishlist}
      members={members}
      onClose={onClose}
      onEdit={() => onAction('edit')}
      onBought={() => onAction('bought')}
      onLetGo={() => onAction('let_go')}
      onPutBack={onPutBack}
    />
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
