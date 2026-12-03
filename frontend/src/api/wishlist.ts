import toast from 'react-hot-toast'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient, apiErrorMessage } from './client'
import { invalidateAfterCategoryChange } from './invalidateAfterCategoryChange'
import { ROOT } from './queryKeys'
import { today } from '../utils/dates'

// The wishlist lives inside the budget: a wish's money is an envelope's
// money. Everything below is served — reach, rollups, cooling, review-due —
// and the client only sorts, filters and formats it. Money arrives as a JSON
// number, like every `ApiModel` response (backend `schemas/base.py`). These
// said `string` long after that stopped being true, and the edit form seeded
// its Cost input from one: Save called `.trim()` on a number and threw before
// any request was sent.

export type FundingMode = 'own' | 'existing' | 'none'
export type WishStatus = 'open' | 'done' | 'dropped'
export type ReachState = 'now' | 'months' | 'no_rate' | 'unlinked'

export interface WishFunding {
  mode: FundingMode
  category_id: string | null
  category_name: string | null
  /** The envelope came from the project rather than the wish itself. */
  inherited: boolean
  /** The wishlist created this envelope; deleting the wish offers to delete it. */
  owns_envelope: boolean
  target_date: string | null
}

export interface WishReach {
  state: ReachState
  months: number | null
  date: string | null
  /** What the wishes ahead in the same envelope still need. */
  ahead_cost: number
  /** 0–1, net of the wishes ahead. */
  progress: number
}

/** An ended wish whose own envelope is still standing: what it holds, and
 *  whether the wish's savings goal is still attached. Served, never derived —
 *  `available` is the budget page's figure. Null once settled, so the prompt
 *  clears itself rather than needing a flag that could disagree. */
export interface WishSettlement {
  category_id: string
  name: string
  available: number
  has_goal: boolean
}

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

export interface Wish {
  id: string
  project_id: string | null
  name: string
  /** Whose wish it is; null is the household's. */
  owner_user_id: string | null
  /** What its page said when read; null until a reading stated a price. */
  price_seen: PriceSeen | null
  /** On a save's answer only: the server says the wish has a new link to
   *  read now. Absent everywhere else. */
  read_link?: boolean
  url: string | null
  notes: string | null
  /** Why it is being waited on, in the person's own words. Apart from notes:
   *  notes describe the thing, this is the reason for the pause. */
  wait_reason: string | null
  cost: number
  priority: number
  /** Pinned as a top priority — an explicit choice, capped at the served
   *  `priority_limit`; distinct from `priority`, the funding-queue order. */
  is_priority: boolean
  status: WishStatus
  funding: WishFunding
  cooling_until: string | null
  cooling: boolean
  /** The day the wish was added, in the person's own date: what a cooling-off
   *  in days counts from. Served, because `created_at` is an instant and the
   *  day it falls on depends on a timezone the server recorded at creation. */
  added_on: string
  last_affirmed_at: string | null
  /** The day they said "still want it", in their own date — the day the
   *  review cadence counts from. Print this, never `last_affirmed_at`'s UTC
   *  day. */
  affirmed_on: string | null
  review_due: boolean
  done_at: string | null
  dropped_at: string | null
  created_at: string
  reach: WishReach | null
  /** Unfinished business: the envelope this ended wish still owns. Null for
   *  an open wish and for one that left nothing behind. */
  settlement: WishSettlement | null
}

export type ProjectState =
  'now' | 'months' | 'no_rate' | 'unlinked' | 'mixed' | 'complete' | 'empty'

export interface ProjectSummary {
  item_count: number
  open_count: number
  total_cost: number
  affordable_now: number
  funded_by: string | null
  state: ProjectState
  complete: boolean
}

export interface WishlistProject {
  id: string
  name: string
  category_id: string | null
  category_name: string | null
  notes: string | null
  sort_order: number
  summary: ProjectSummary
}

export interface DrainAffected {
  item_id: string
  name: string
  months_further: number | null
}

export interface DrainMove {
  move_id: string
  month: string
  date: string
  amount: number
  from_category_id: string
  from_name: string
  to_category_id: string | null
  to_name: string
  affected: DrainAffected[]
}

export interface Drains {
  month: string
  total: number
  moves: DrainMove[]
}

export interface WishlistSettings {
  cooling_days: number
  review_after_days: number
}

export interface Wishlist {
  enabled: boolean
  items: Wish[]
  history: Wish[]
  projects: WishlistProject[]
  still_wanted: { count: number; of: number; months: number }
  review_due_count: number
  settings: WishlistSettings
  /** The pin cap, served — the client never spells its own 3. */
  priority_limit: number
  /** The longest cooling-off in days, served for the same reason. */
  max_cooling_days: number
  /** How long a "why I'm waiting" may be. The server's limit, served so the
   *  form never spells its own. */
  max_wait_reason: number
  /** How long "where it was seen" may be on a hand-entered price. */
  max_price_note: number
  /** The review cadence's bounds, served so the settings form refuses what
   *  the server would refuse rather than spelling its own 7 and 365. */
  min_review_days: number
  max_review_days: number
  drains: Drains | null
}

export interface FundingIn {
  mode: FundingMode
  category_id?: string | null
  want_by?: string | null
}

export interface WishCreate {
  name: string
  /** Left out, it is the person adding it's; null is the household's. */
  owner_user_id?: string | null
  cost: number
  url?: string | null
  notes?: string | null
  wait_reason?: string | null
  project_id?: string | null
  priority?: number | null
  cooling_days?: number | null
  /** The browser's today: the day the wish is added, which a cooling-off in
   *  days counts from now and on every later edit. */
  client_today?: string
  funding: FundingIn
}

export interface WishUpdate {
  /** The browser's today. A status change stamps it as the day the wish
   *  ended; the server's own clock is already tomorrow every evening west of
   *  UTC, and the discipline report buckets endings by that date. Sent on
   *  every update by `useUpdateWish`, so no call site has to remember. */
  client_today?: string
  name?: string
  /** Null hands the wish to the household. */
  owner_user_id?: string | null
  cost?: number
  url?: string | null
  notes?: string | null
  wait_reason?: string | null
  project_id?: string | null
  priority?: number
  is_priority?: boolean
  status?: WishStatus
  cooling_until?: string | null
  /** The cooling-off as days after the wish was added — the other spelling of
   *  `cooling_until`. The server resolves the date and refuses both at once. */
  cooling_days?: number
  funding?: FundingIn
}

export interface ProjectCreate {
  name: string
  category_id?: string | null
  notes?: string | null
}

export interface ProjectUpdate {
  name?: string
  category_id?: string | null
  notes?: string | null
}

/** The envelope a deleted wish owned, offered for deletion with it. */
export interface WishEnvelope {
  category_id: string
  name: string
  available: number
}

export interface DeleteWishResult {
  envelope: WishEnvelope | null
}

export function useWishlist(budgetId: string | null, enabled = true) {
  return useQuery({
    queryKey: [ROOT.wishlist, budgetId],
    // `today` because cooling-off, review-due and every reach date are
    // answers about a particular day, and only the browser knows which.
    queryFn: () =>
      apiClient
        .get<Wishlist>(`/${budgetId}/wishlist`, { params: { today: today() } })
        .then((r) => r.data),
    enabled: !!budgetId && enabled,
    staleTime: 30_000,
  })
}

function useWishlistMutation<TVars, TResult>(
  budgetId: string,
  fn: (vars: TVars) => Promise<TResult>,
  failure: string,
  { quiet = false, touchesCategory = true }: { quiet?: boolean; touchesCategory?: boolean } = {}
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
      // An own envelope is a real category with a goal, so those mutations
      // must tell the budget page and every picker. The rest — a pin, an
      // affirmation, a reorder, a settings change — touch no category, and
      // sweeping ~20 query roots on a pin click refetched the month, the
      // register and every report to redraw one word.
      if (touchesCategory) invalidateAfterCategoryChange(qc, budgetId)
    },
    onError: quiet ? undefined : (e) => toast.error(apiErrorMessage(e, failure)),
  })
}

export function useCreateWish(budgetId: string) {
  // Quiet: the form shows the server's reason inline (a name clash, say).
  return useWishlistMutation<WishCreate, Wish>(
    budgetId,
    (body) => apiClient.post<Wish>(`/${budgetId}/wishlist`, body).then((r) => r.data),
    'Could not add the wish',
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
    'Could not save the wish'
  )
}

export function useDeleteWish(budgetId: string) {
  return useWishlistMutation<string, DeleteWishResult>(
    budgetId,
    (id) =>
      apiClient
        .delete<DeleteWishResult>(`/${budgetId}/wishlist/${id}`, {
          params: { today: today() },
        })
        .then((r) => r.data),
    'Could not delete the wish'
  )
}

export interface SettleWish {
  id: string
  /** Sent by the hook; which month's balance the move is measured in. */
  client_today?: string
  /** Null means Ready to Assign — where the category-delete flow and the
   *  wishlist off-switch both send envelope money. */
  destination_category_id?: string | null
  /** Keep the (now empty, goal-less) envelope instead of archiving it. */
  keep_envelope?: boolean
}

export function useSettleWish(budgetId: string) {
  // Quiet: the dialog shows the server's reason inline, beside the choice
  // that caused it (a card-linked envelope refusing to archive, say).
  return useWishlistMutation<SettleWish, Wish>(
    budgetId,
    ({ id, ...body }) =>
      apiClient
        .post<Wish>(`/${budgetId}/wishlist/${id}/settle`, { client_today: today(), ...body })
        .then((r) => r.data),
    'Could not settle the envelope',
    { quiet: true }
  )
}

export function useAffirmWish(budgetId: string) {
  return useWishlistMutation<string, void>(
    budgetId,
    (id) =>
      apiClient
        .post(`/${budgetId}/wishlist/${id}/affirm`, null, { params: { today: today() } })
        .then(() => undefined),
    'Could not save',
    { touchesCategory: false }
  )
}

export function useReorderWishes(budgetId: string) {
  return useWishlistMutation<string[], void>(
    budgetId,
    (item_ids) =>
      apiClient.post(`/${budgetId}/wishlist/reorder`, { item_ids }).then(() => undefined),
    'Could not reorder',
    { touchesCategory: false }
  )
}

export function useCreateProject(budgetId: string) {
  return useWishlistMutation<ProjectCreate, WishlistProject>(
    budgetId,
    (body) =>
      apiClient.post<WishlistProject>(`/${budgetId}/wishlist/projects`, body).then((r) => r.data),
    'Could not add the project',
    { quiet: true }
  )
}

export function useUpdateProject(budgetId: string) {
  return useWishlistMutation<{ id: string } & ProjectUpdate, WishlistProject>(
    budgetId,
    ({ id, ...body }) =>
      apiClient
        .patch<WishlistProject>(`/${budgetId}/wishlist/projects/${id}`, body)
        .then((r) => r.data),
    'Could not save the project'
  )
}

export function useDeleteProject(budgetId: string) {
  return useWishlistMutation<string, void>(
    budgetId,
    (id) => apiClient.delete(`/${budgetId}/wishlist/projects/${id}`).then(() => undefined),
    'Could not delete the project'
  )
}

export function useSetWishlistSettings(budgetId: string) {
  return useWishlistMutation<Partial<WishlistSettings>, WishlistSettings>(
    budgetId,
    (body) =>
      apiClient.put<WishlistSettings>(`/${budgetId}/wishlist/settings`, body).then((r) => r.data),
    'Could not save settings',
    { touchesCategory: false }
  )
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

/** Read the wish's page now. Quiet: the caller says how it went, in the
 *  server's words when it could not. */
export function useCheckWishPrice(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (wishId: string) =>
      apiClient.post<PageReading>(`/${budgetId}/wishlist/${wishId}/readings`).then((r) => r.data),
    onSuccess: (_, wishId) => {
      invalidatePrices(qc, budgetId, wishId)
    },
  })
}

/** What a change to a wish's prices refetches: the wish list, whose
 *  `price_seen` moves with it, and the wish's own history. */
function invalidatePrices(qc: ReturnType<typeof useQueryClient>, budgetId: string, wishId: string) {
  void qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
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
