import toast from 'react-hot-toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, apiErrorMessage } from './client'
import { ROOT } from './queryKeys'
import { wishlistReportKey } from './reports'
import { today } from '../utils/dates'
import { attachmentForm } from './attachments'
import { fetchBlobUrl } from './blobUrls'
import type { WishlistFigures, WishlistRange } from '../types'

// The wishlist curbs impulse spending: something wanted is written down,
// waited on, then bought or let go. It is not part of the budget — an item
// only NAMES the envelope it would come out of, read-only, so the list can
// say whether it is fundable. Everything below is served (cool-off, the
// envelope's balance, a priority sharing it, the figures) and the client only
// sorts, filters and formats it. Backend: `api/v1/schemas/wishlist.py`.
// Money arrives as a JSON number, like every `ApiModel` response.

export type WishStatus = 'wanted' | 'bought' | 'let_go'
export type { CheckCadence } from '../utils/checkCadence'
import type { CheckCadence } from '../utils/checkCadence'
export type MarkKind = 'none' | 'drop_pct' | 'at_or_under'
export type { WishDaysToBuy, WishlistFigures, WishlistRange } from '../types'

/** One price a page stated, when someone read it. */
export interface PricePoint {
  snapshot_id: string
  price: number
  currency: string | null
  /** Where it sorts. For a price entered by hand, show `seen_on`. */
  seen_at: string
  /** For a price entered by hand: the day chosen, ISO, shown as is. */
  seen_on: string | null
  /** chat | check | hand */
  source: string
  /** For a price entered by hand: where it was seen. */
  note: string | null
  user_id: string | null
  has_screenshot: boolean
}

/** What a wish's page said: the latest stated price and the last different
 *  one before it (`domain/price_seen.py`). The household's own readings,
 *  never anyone else's history. */
export interface PriceSeen extends PricePoint {
  earlier: PricePoint | null
  /** Times the page was read, priced or not. */
  readings: number
}

/** One reading of a wish's price (`GET …/wishlist/{id}/readings`): what
 *  its page said, or — with `source` "hand" — a price someone entered. */
export interface PageReading {
  id: string
  /** Null for a price entered by hand. */
  url: string | null
  final_url: string | null
  title: string | null
  price: number | null
  currency: string | null
  /** browser | flaresolverr | direct; null for a price entered by hand */
  via: string | null
  /** chat | check | hand */
  source: string
  has_screenshot: boolean
  seen_at: string
  /** For a price entered by hand: the day chosen, ISO, shown as is. */
  seen_on: string | null
  /** Where a hand-entered price was seen ("in store"). */
  note: string | null
  /** Who took the reading or entered the price, when known. */
  user_name: string | null
}

/** A price someone saw, entered by hand (`POST …/wishlist/{id}/prices`). */
export interface HandPriceIn {
  price: number
  /** The day they saw it, ISO. */
  seen_on: string
  note?: string | null
}

/** The envelope an item would come out of, as the budget page reads it.
 *  Read-only: the wishlist never writes to it. */
export interface WishEnvelope {
  category_id: string
  name: string
  available: number
}

/** A priority naming the same envelope, and what buying this item first would
 *  leave toward it (`guide.wishlist.priority_share`). */
export interface WishPriorityShare {
  item_id: string
  name: string
  /** The priority's own price now. */
  price: number
  available: number
  left_after: number
}

/** An item's cool-off, served for the reader's date. */
export interface WishCooling {
  until: string | null
  /** 0 once the cool-off is over. */
  days_left: number
  /** Days since it ended; null while it runs or when there was none. */
  days_past: number | null
}

/** How a bought or let-go item ended (`guide.wishlist.ending_of`), counted
 *  the way the figures count it — so a History row and the figure above it
 *  cannot disagree about one item. */
export interface WishEnding {
  on: string | null
  /** Days from adding to the ending; null for an old row with no date. */
  days: number | null
  /** Days after (+) or before (−) the cool-off ended; null with none. */
  vs_cooling: number | null
  waited_out: boolean
}

/** Whether an item's price mark is reached (`guide.wishlist.mark_state`):
 *  the price meets it AND the envelope it would come out of holds enough.
 *  Served; the client never works it out. */
export interface WishMark {
  reached: boolean
  /** When the reading that reached it was taken; null while not reached. */
  reached_at: string | null
  /** Whether the person looking is someone the mark is for: its owner, or
   *  any member for a household item (`mark_is_for`). */
  for_viewer: boolean
}

export interface Wish {
  id: string
  name: string
  vendor: string | null
  /** Whose it is; null is the household's. */
  owner_user_id: string | null
  url: string | null
  /** Markdown. */
  notes: string | null
  /** Why it is being waited on, in the person's own words. */
  wait_reason: string | null
  /** The price of one the person typed. Shown only in the edit form: every
   *  current price shown is `price_now`, every total `total_now`. */
  price: number
  /** What one costs now (`guide.wishlist.price_now`): the latest price seen,
   *  else `price`. */
  price_now: number
  /** How many are wanted; on a bought row, how many that purchase took. */
  quantity: number
  /** What they all cost now (`guide.wishlist.line_total`). Served, never
   *  multiplied here: the figures, the envelope check and the chat read the
   *  same total. */
  total_now: number
  /** On a bought row split off by a partial purchase, the item it came off. */
  bought_from_id: string | null
  transaction_id: string | null
  /** The register row this purchase was, as it reads now; null when unlinked
   *  or since deleted. */
  transaction: LinkedTransaction | null
  status: WishStatus
  /** This owner's one priority (the household counts as an owner). */
  is_priority: boolean
  tag_ids: string[]
  /** The day it was added, in the person's own date: what a cool-off in days
   *  counts from. */
  added_on: string
  cooling_until: string | null
  /** The cool-off's length in days; put back restarts one this long from
   *  today. Null with no cool-off. */
  cooling_days: number | null
  bought_on: string | null
  /** What was paid, when they said; null is "not said", not zero. */
  paid: number | null
  let_go_on: string | null
  let_go_reason: string | null
  /** Names the current picture's bytes; null with none. A new picture is a
   *  new key, so a cached picture is never a stale one. */
  picture_key: string | null
  check_cadence: CheckCadence
  /** When the price watch next reads its page (the server's day); null while
   *  the cadence is off. */
  next_check_on: string | null
  mark_kind: MarkKind
  mark_value: number | null
  mark_from: number | null
  /** Why the last check could not read its page; cleared by a reading. */
  last_check_error: string | null
  created_at: string
  /** Null with none, or one since deleted ("No envelope"). */
  envelope: WishEnvelope | null
  priority_share: WishPriorityShare | null
  cooling: WishCooling
  /** What its page said when read, or a price entered by hand. */
  price_seen: PriceSeen | null
  /** How it ended; null while it is wanted. */
  ending: WishEnding | null
  mark: WishMark
  /** On a save's answer only: the item has a new link to read now. */
  read_link?: boolean
  /** On a save's answer only: why the picture from its link was not kept. */
  picture_note?: string | null
  /** On an add's answer only: its undo batch, which a picture chosen in the
   *  add form joins (`useSetWishPicture`'s `batch`). */
  change_batch?: string | null
}

/** A register row a purchase points at. It is only pointed at: linking
 *  never writes the transaction. */
export interface LinkedTransaction {
  id: string
  account_id: string
  /** The register row's date. */
  on: string
  /** As the register stores it: spending is negative. */
  amount: number
  payee: string | null
  account: string
}

export interface WishTag {
  id: string
  name: string
  /** Live items carrying it, by where they are. */
  wanted: number
  bought: number
  let_go: number
}

export interface WishlistSettings {
  cooling_days: number
}

/** The server's limits, served so the forms never spell their own. */
export interface WishlistLimits {
  max_cooling_days: number
  max_name: number
  max_vendor: number
  max_url: number
  max_notes: number
  max_wait_reason: number
  max_let_go_reason: number
  max_tag: number
  max_price_note: number
  max_quantity: number
}

export interface Wishlist {
  enabled: boolean
  /** Every live item, wanted, bought and let go alike. */
  items: Wish[]
  tags: WishTag[]
  figures: WishlistFigures
  settings: WishlistSettings
  limits: WishlistLimits
  /** Whether pages are read at all (System → AI). Off, a check cadence reads
   *  nothing. */
  reads_links: boolean
}

/** What the add and edit forms both send. */
interface WishFields {
  /** Left out on create, the person adding it's; null is the household's. */
  owner_user_id?: string | null
  vendor?: string | null
  url?: string | null
  notes?: string | null
  wait_reason?: string | null
  /** The envelope it would come out of; null for none. */
  category_id?: string | null
  /** The whole tag set — replaces what it had. */
  tag_ids?: string[]
  check_cadence?: CheckCadence
  mark_kind?: MarkKind
  mark_value?: number | null
  /** A picture to fetch from a shop's page and keep (Fill from link's
   *  `image_url`). A failure keeps the item and says why in `picture_note`. */
  picture_url?: string | null
  /** Make it its owner's priority (taking over from theirs), or stop — in
   *  the same undo as the rest of the save. Left out, unchanged. */
  is_priority?: boolean
  /** The browser's today, sent by the hooks: the day an item is added, which
   *  its cool-off counts from. */
  client_today?: string
}

export interface WishCreate extends WishFields {
  name: string
  price?: number
  /** How many are wanted; `price` is of one. Left out, one. */
  quantity?: number
  /** Left out, the household's usual. */
  cooling_days?: number | null
}

export interface WishUpdate extends WishFields {
  name?: string
  price?: number
  quantity?: number
  cooling_until?: string | null
  /** The cool-off as days after the item was added — the other spelling of
   *  `cooling_until`. The server refuses both at once. */
  cooling_days?: number
}

export interface PriorityResult {
  item: Wish
  /** The same owner's priority this one took over from, if any. */
  replaced: Wish | null
}

export interface SimilarQuery {
  name: string
  vendor?: string | null
  url?: string | null
  /** The item being edited, which is never "like itself". */
  exclude_id?: string | null
}

export interface SimilarWish {
  item: Wish
  /** "link" — the same page; "name" — a close name. */
  reason: 'link' | 'name'
}

/** What a link's page says, read without keeping anything
 *  (`POST …/wishlist/link-fill`). */
export interface LinkFill {
  url: string
  title: string | null
  /** The shop's site, "trailhead.example". */
  vendor: string | null
  /** Only in the budget's currency; otherwise null and `price_left_out`. */
  price: number | null
  currency: string | null
  price_left_out: boolean
  image_url: string | null
}

export type WishOutcome = 'bought' | 'let_go'

/** What the item's ending would read, and what the figures would then say
 *  (`GET …/wishlist/{id}/ending`) — the same rule that records it. */
export interface EndingPreview {
  ending: WishEnding
  figures: WishlistFigures
  /** Whether the day falls in the figures' window ("this year"). */
  in_window: boolean
  /** What the previewed number cost at today's price — the paid the Bought
   *  dialog offers, multiplied on the server (`line_total`). */
  price_of_these: number
}

export function useWishlist(
  budgetId: string | null,
  range: WishlistRange = 'year',
  enabled = true
) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId, range],
    // `today` because cool-off and the figures' window are answers about a
    // particular day, and only the browser knows which.
    queryFn: () =>
      apiClient
        .get<Wishlist>(`/${budgetId}/wishlist`, { params: { today: today(), range } })
        .then((r) => r.data),
    enabled: !!budgetId && enabled,
    staleTime: 30_000,
  })
}

/** Whether the menu shows a dot beside Wishlist for the viewer
 *  (`guide.wishlist.dot_visible_to`).
 *
 *  Under the wishlist's key, so every wishlist write and every price check
 *  refetches it with the list (`useWishlistMutation`, `invalidatePrices`).
 *  The daily price watch writes with nobody looking, so it is also asked
 *  again when the window comes back into focus — the app's default is not
 *  to — and is otherwise good for a few minutes. */
export function useWishlistAttention(budgetId: string | null, enabled = true) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId, 'attention'],
    queryFn: () =>
      apiClient
        .get<{ dot: boolean }>(`/${budgetId}/wishlist/attention`, { params: { today: today() } })
        .then((r) => r.data),
    enabled: !!budgetId && enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
  })
}

/** Items still wanted that look like what the add form has typed. */
export function useSimilarWishes(budgetId: string | null, query: SimilarQuery | null) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId, 'similar', query],
    queryFn: () =>
      apiClient
        .post<SimilarWish[]>(`/${budgetId}/wishlist/similar`, query, {
          params: { today: today() },
        })
        .then((r) => r.data),
    enabled: !!budgetId && !!query && (!!query.name.trim() || !!query.url),
    staleTime: 10_000,
  })
}

export function useWishTags(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId, 'tags'],
    queryFn: () => apiClient.get<WishTag[]>(`/${budgetId}/wishlist/tags`).then((r) => r.data),
    enabled: !!budgetId,
  })
}

/** Every wishlist write refetches the wishlist and the Wishlist report (its
 *  figures are the same items'), and nothing of the budget's: an item only
 *  names an envelope, so no write here touches the budget. */
function useWishlistMutation<TVars, TResult>(
  budgetId: string,
  fn: (vars: TVars) => Promise<TResult>,
  failure: string,
  { quiet = false }: { quiet?: boolean } = {}
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
      qc.invalidateQueries({ queryKey: wishlistReportKey(budgetId) })
    },
    onError: quiet ? undefined : (e) => toast.error(apiErrorMessage(e, failure)),
  })
}

export function useCreateWish(budgetId: string) {
  // Quiet: the form shows the server's reason inline.
  return useWishlistMutation<WishCreate, Wish>(
    budgetId,
    (body) =>
      apiClient
        .post<Wish>(`/${budgetId}/wishlist`, { client_today: today(), ...body })
        .then((r) => r.data),
    'Could not add the item',
    { quiet: true }
  )
}

export function useUpdateWish(budgetId: string) {
  return useWishlistMutation<{ id: string } & WishUpdate, Wish>(
    budgetId,
    ({ id, ...body }) =>
      apiClient
        .patch<Wish>(`/${budgetId}/wishlist/${id}`, { client_today: today(), ...body })
        .then((r) => r.data),
    'Could not save the item'
  )
}

export function useDeleteWish(budgetId: string) {
  return useWishlistMutation<string, void>(
    budgetId,
    (id) => apiClient.delete(`/${budgetId}/wishlist/${id}`).then(() => undefined),
    'Could not delete the item'
  )
}

export interface BoughtIn {
  id: string
  /** The day it was bought, ISO: never before it was added nor after today. */
  on: string
  /** What this purchase cost all together. Left out is "not said". */
  paid?: number | null
  /** How many were bought. Left out is all still wanted; fewer splits a
   *  bought row off and leaves the rest wanted. */
  quantity?: number
  /** The register row it was. Only pointed at, never written. */
  transaction_id?: string | null
  client_today?: string
}

export function useMarkBought(budgetId: string) {
  return useWishlistMutation<BoughtIn, Wish>(
    budgetId,
    ({ id, ...body }) =>
      apiClient
        .post<Wish>(`/${budgetId}/wishlist/${id}/bought`, { client_today: today(), ...body })
        .then((r) => r.data),
    'Could not mark it bought',
    { quiet: true }
  )
}

export interface CandidateQuery {
  /** The purchase date the suggestions sit around (ISO). */
  on: string
  quantity: number
  /** "Search the register…": any date, payee or memo. Empty for suggestions. */
  q: string
}

/** Register spending a purchase might be: the likeliest few around its date,
 *  or with `q` the newest whose payee or memo holds it. */
export function usePurchaseCandidates(
  budgetId: string,
  wishId: string | null,
  query: CandidateQuery
) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId, 'candidates', wishId, query],
    queryFn: () =>
      apiClient
        .get<LinkedTransaction[]>(`/${budgetId}/wishlist/${wishId}/purchase-candidates`, {
          params: { on: query.on, quantity: query.quantity, ...(query.q ? { q: query.q } : {}) },
        })
        .then((r) => r.data),
    enabled: !!wishId,
    staleTime: 30_000,
  })
}

export function useLetGo(budgetId: string) {
  return useWishlistMutation<{ id: string; reason?: string | null; client_today?: string }, Wish>(
    budgetId,
    ({ id, ...body }) =>
      apiClient
        .post<Wish>(`/${budgetId}/wishlist/${id}/let-go`, { client_today: today(), ...body })
        .then((r) => r.data),
    'Could not let it go',
    // Quiet: the dialog shows the server's reason in its footer.
    { quiet: true }
  )
}

export function usePutBack(budgetId: string) {
  return useWishlistMutation<string, Wish>(
    budgetId,
    (id) =>
      apiClient
        .post<Wish>(`/${budgetId}/wishlist/${id}/put-back`, { client_today: today() })
        .then((r) => r.data),
    'Could not put it back'
  )
}

/** Make an item its owner's priority (replacing theirs), or stop. */
export function useSetPriority(budgetId: string) {
  return useWishlistMutation<{ id: string; on: boolean }, PriorityResult>(
    budgetId,
    ({ id, on }) =>
      apiClient
        .post<PriorityResult>(`/${budgetId}/wishlist/${id}/priority`, {
          on,
          client_today: today(),
        })
        .then((r) => r.data),
    'Could not change the priority'
  )
}

/** Opening an item stamps it noticed, which clears the menu dot. */
export function useNoticeWish(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient
        .post(`/${budgetId}/wishlist/${id}/noticed`, null, { params: { today: today() } })
        .then(() => undefined),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId, 'attention'] })
    },
  })
}

export function useCreateWishTag(budgetId: string) {
  return useWishlistMutation<string, WishTag>(
    budgetId,
    (name) => apiClient.post<WishTag>(`/${budgetId}/wishlist/tags`, { name }).then((r) => r.data),
    'Could not add the tag',
    { quiet: true }
  )
}

export function useRenameWishTag(budgetId: string) {
  return useWishlistMutation<{ id: string; name: string }, WishTag>(
    budgetId,
    ({ id, name }) =>
      apiClient.patch<WishTag>(`/${budgetId}/wishlist/tags/${id}`, { name }).then((r) => r.data),
    'Could not rename the tag',
    { quiet: true }
  )
}

/** Move a tag's items onto `into`, then delete it. Returns the survivor. */
export function useMergeWishTag(budgetId: string) {
  return useWishlistMutation<{ id: string; into: string }, WishTag>(
    budgetId,
    ({ id, into }) =>
      apiClient
        .post<WishTag>(`/${budgetId}/wishlist/tags/${id}/merge`, { into })
        .then((r) => r.data),
    'Could not merge the tags'
  )
}

/** Delete a tag. It only comes off its items; the items stay. */
export function useDeleteWishTag(budgetId: string) {
  return useWishlistMutation<string, void>(
    budgetId,
    (id) => apiClient.delete(`/${budgetId}/wishlist/tags/${id}`).then(() => undefined),
    'Could not delete the tag'
  )
}

export function useSetWishlistSettings(budgetId: string) {
  return useWishlistMutation<Partial<WishlistSettings>, WishlistSettings>(
    budgetId,
    (body) =>
      apiClient.put<WishlistSettings>(`/${budgetId}/wishlist/settings`, body).then((r) => r.data),
    'Could not save settings'
  )
}

/** Read a link's page for the add form. Quiet: the form says why not. */
export function useLinkFill(budgetId: string) {
  return useMutation({
    mutationFn: (url: string) =>
      apiClient.post<LinkFill>(`/${budgetId}/wishlist/link-fill`, { url }).then((r) => r.data),
  })
}

/** What marking the item bought on `on` — or letting it go today — would
 *  read. Null `id` waits. */
export function useEndingPreview(
  budgetId: string,
  id: string | null,
  outcome: WishOutcome,
  on: string | null,
  /** For Bought: how many. Left out, all still wanted. */
  quantity?: number
) {
  return useQuery({
    queryKey: [ROOT.wishEnding, budgetId, id, outcome, on, quantity ?? null],
    queryFn: () =>
      apiClient
        .get<EndingPreview>(`/${budgetId}/wishlist/${id}/ending`, {
          params: { outcome, on: on ?? undefined, today: today(), quantity },
        })
        .then((r) => r.data),
    enabled: !!id && (outcome === 'let_go' || !!on),
    retry: false,
  })
}

/** Give an item a picture from a file, shrunk before it is sent the way a
 *  receipt is. `batch` (an add's `change_batch`) makes it part of that add's
 *  undo. Quiet: the caller says why not. */
export function useSetWishPicture(budgetId: string) {
  return useWishlistMutation<{ id: string; file: File; batch?: string | null }, Wish>(
    budgetId,
    async ({ id, file, batch }) => {
      const form = await attachmentForm(file)
      if (batch) form.append('batch', batch)
      return apiClient.put<Wish>(`/${budgetId}/wishlist/${id}/picture`, form).then((r) => r.data)
    },
    'Could not keep the picture',
    { quiet: true }
  )
}

export function useRemoveWishPicture(budgetId: string) {
  return useWishlistMutation<string, Wish>(
    budgetId,
    (id) =>
      apiClient
        .delete<Wish>(`/${budgetId}/wishlist/${id}/picture`, { params: { today: today() } })
        .then((r) => r.data),
    'Could not remove the picture'
  )
}

/** An item's picture as a URL an <img> can show, fetched once per picture
 *  (`api/blobUrls.ts`, which receipts share). */
export function useWishPicture(
  budgetId: string | null,
  wish: Pick<Wish, 'id' | 'picture_key'> | null
) {
  const key = wish?.picture_key ?? null
  return useQuery({
    queryKey: [ROOT.wishPicture, budgetId, wish?.id, key],
    queryFn: () =>
      fetchBlobUrl(`wish-picture:${wish!.id}:${key}`, `/${budgetId}/wishlist/${wish!.id}/picture`),
    enabled: !!budgetId && !!wish && !!key,
    staleTime: Infinity,
  })
}

function asDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

/** Every kept reading of a wish's page, newest first. */
export function useWishReadings(budgetId: string, wishId: string | null) {
  return useQuery({
    queryKey: [ROOT.wishReadings, budgetId, wishId],
    queryFn: () =>
      apiClient.get<PageReading[]>(`/${budgetId}/wishlist/${wishId}/readings`).then((r) => r.data),
    enabled: !!wishId,
  })
}

/** Read the wish's page now — the daily price watch's own check. Quiet: the
 *  caller says how it went, in the server's words when it could not. Either
 *  way the item is refetched: a failure is kept on it (`last_check_error`),
 *  a reading clears that, and both move its next check — and a reading may
 *  reach a mark, which the menu dot answers to. */
/** A check of a wish's page. `take_picture` is for the read straight after
 *  a save: the picture the page names becomes the item's if it still has
 *  none, joined to the add's undo by `batch` (`CheckNowIn`). */
export interface CheckNow {
  id: string
  take_picture?: boolean
  batch?: string | null
}

export function useCheckWishPrice(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...body }: CheckNow) =>
      apiClient
        .post<PageReading>(
          `/${budgetId}/wishlist/${id}/readings`,
          body.take_picture ? body : undefined
        )
        .then((r) => r.data),
    onSettled: (_, __, { id }) => {
      invalidatePrices(qc, budgetId, id)
    },
  })
}

/** What a change to a wish's prices refetches: the wish list, whose
 *  `price_seen` moves with it, the Wishlist report, and the wish's own
 *  history. */
function invalidatePrices(qc: ReturnType<typeof useQueryClient>, budgetId: string, wishId: string) {
  void qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
  void qc.invalidateQueries({ queryKey: wishlistReportKey(budgetId) })
  void qc.invalidateQueries({ queryKey: [ROOT.wishReadings, budgetId, wishId] })
}

/** Add a price someone saw, on the day they saw it. */
export function useAddWishPrice(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ wishId, body }: { wishId: string; body: HandPriceIn }) =>
      apiClient
        .post<PageReading>(`/${budgetId}/wishlist/${wishId}/prices`, {
          ...body,
          client_today: today(),
          // Minutes east of UTC: a price for an earlier day sorts at the end
          // of that day here, after the page's readings of it.
          client_utc_offset: -new Date().getTimezoneOffset(),
        })
        .then((r) => r.data),
    onSuccess: (_, { wishId }) => {
      invalidatePrices(qc, budgetId, wishId)
    },
  })
}

/** Remove a price entered by hand. A page's reading is never removed. The
 *  change it made comes back for the toast's Undo. */
export function useRemoveWishPrice(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ wishId, readingId }: { wishId: string; readingId: string }) =>
      apiClient
        .delete<{ change_id: string }>(`/${budgetId}/wishlist/${wishId}/prices/${readingId}`)
        .then((r) => r.data),
    onSuccess: (_, { wishId }) => {
      invalidatePrices(qc, budgetId, wishId)
    },
  })
}

/** A kept picture of a page, as a URL an <img> can show. The bytes behind a
 *  reading never change, so it is fetched once.
 *
 *  A data URL, not an object URL: an object URL holds its bytes until it is
 *  revoked, and nothing revokes one when the query leaves the cache — every
 *  History dialog opened would have kept its pictures for the life of the
 *  tab. A data URL is just a string, and goes with the cache entry. */
export function usePageSnapshotPicture(budgetId: string, snapshotId: string | null) {
  return useQuery({
    queryKey: [ROOT.pageSnapshotPicture, budgetId, snapshotId],
    queryFn: async () => {
      const { data } = await apiClient.get<Blob>(
        `/${budgetId}/page-snapshots/${snapshotId}/screenshot`,
        { responseType: 'blob' }
      )
      return await asDataUrl(data)
    },
    enabled: !!snapshotId,
    staleTime: Infinity,
  })
}
