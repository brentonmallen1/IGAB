import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueries,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useMemo } from 'react'
import toast from 'react-hot-toast'
import { apiClient, apiErrorMessage } from './client'
import type {
  BankMatch,
  BudgetTransactionsResponse,
  BulkActionResult,
  MergeKeep,
  MergePreview,
  SimilarTransaction,
  SplitCreate,
  Transaction,
  TransactionCreate,
} from '../types'
import type { TransactionFilters } from '../utils/searchParser'
import { hasActiveFilters } from '../utils/searchParser'
import { invalidateAfterTransactionChange } from './invalidateAfterTransactionChange'
import { invalidateMatchLists } from './simplefin'
import { bankMatchMessage } from '../utils/bankMatchMessage'
import { ROOT } from './queryKeys'
import { reportBulkFailures } from './reportBulkFailures'
// One implementation, in payees.ts. Re-exported because four components
// import it from here and the name is the same hook either way.
export { usePayees } from './payees'

const PAGE_SIZE = 100
const FILTERED_LIMIT = 2000

/**
 * Filters → query params, for both registers.
 *
 * These were fifteen near-identical lines in each hook, differing by one:
 * `account_ids`, which only the all-accounts register can use. That difference
 * was correct and unmarked, so every new filter had to be remembered in two
 * places and the omission would have looked exactly like the intended one.
 *
 * `account_ids` is emitted unconditionally — the per-account register never
 * sets `accountIds` (it is the `account:` search token, all-accounts only), and
 * `useInfiniteRegister` scopes one account's register by setting it after.
 *
 * `hasActiveFilters` is the third list that has to agree with this one: it
 * picks FILTERED_LIMIT over PAGE_SIZE, so a filter missing from it makes a
 * register stop at 100 rows while claiming to be complete.
 */
export function transactionFilterParams(filters: TransactionFilters): Record<string, unknown> {
  const params: Record<string, unknown> = {}
  if (filters.text) params.search = filters.text
  if (filters.cleared) params.cleared = filters.cleared
  if (filters.uncategorized) params.uncategorized = true
  if (filters.unapproved) params.unapproved = true
  if (filters.isOrMode) params.is_or_mode = true
  if (filters.categoryIds?.length) params.category_ids = filters.categoryIds.join(',')
  if (filters.payeeIds?.length) params.payee_ids = filters.payeeIds.join(',')
  if (filters.accountIds?.length) params.account_ids = filters.accountIds.join(',')
  if (filters.amountMin != null) params.amount_min = filters.amountMin
  if (filters.amountMax != null) params.amount_max = filters.amountMax
  if (filters.hasAttachment != null) params.has_attachment = filters.hasAttachment
  if (filters.excludeCleared) params.exclude_cleared = filters.excludeCleared
  if (filters.unreconciled) params.unreconciled = true
  if (filters.startDate) params.start_date = filters.startDate
  if (filters.endDate) params.end_date = filters.endDate
  if (filters.direction) params.direction = filters.direction
  if (filters.isTransfer != null) params.is_transfer = filters.isTransfer
  if (filters.unpairedTransfers) params.unpaired_transfers = true
  return params
}

/**
 * A register's rows, page by page: one account's (`accountId`) or every
 * account's (`null`).
 *
 * Both read `GET /{budget_id}/transactions`. The per-account register used
 * `/accounts/{id}/transactions`, a second listing whose filter clause had
 * drifted from this one's; it is now a view of this one on the server, kept
 * for API keys, and the register no longer needs it.
 *
 * `ledger` is the running-balance register: the server pages in its ledger
 * order (attention rows first, then date) and sends each row's balance. Only
 * for one account — a running total across accounts is not a balance of
 * anything. The order is in the key, so turning it on does not reuse pages
 * that arrived in the other order.
 *
 * The keys stay `[transactions, accountId, …]` and `[allTransactions, budgetId,
 * …]`: every invalidation in the app addresses those prefixes.
 */
const registerKeys = {
  account: (accountId: string, filters: TransactionFilters, order: string) =>
    [ROOT.transactions, accountId, filters, order] as const,
  all: (budgetId: string | null, filters: TransactionFilters) =>
    [ROOT.allTransactions, budgetId, filters] as const,
}

export function useInfiniteRegister(
  budgetId: string | null,
  accountId: string | null,
  filters: TransactionFilters = {},
  { ledger = false }: { ledger?: boolean } = {}
) {
  const filtered = hasActiveFilters(filters)
  const limit = filtered ? FILTERED_LIMIT : PAGE_SIZE
  const order = accountId && ledger ? 'ledger' : 'register'

  return useInfiniteQuery({
    queryKey: accountId
      ? registerKeys.account(accountId, filters, order)
      : registerKeys.all(budgetId, filters),
    queryFn: async ({ pageParam }) => {
      const params: Record<string, unknown> = { limit, offset: pageParam, order }
      Object.assign(params, transactionFilterParams(filters))
      if (accountId) params.account_ids = accountId
      if (order === 'ledger') params.running_balance = true
      const { data } = await apiClient.get<BudgetTransactionsResponse>(
        `/${budgetId}/transactions`,
        { params }
      )
      return data
    },
    getNextPageParam: (lastPage, allPages) => {
      if (filtered || lastPage.transactions.length < limit) return undefined
      return allPages.reduce((n, page) => n + page.transactions.length, 0)
    },
    initialPageParam: 0,
    enabled: !!budgetId,
    staleTime: 10_000,
  })
}

export interface BudgetTransactionParams {
  startDate: string
  endDate: string
  scope: 'parent' | 'leaf'
  direction?: 'outflow' | 'inflow'
  categoryIds?: string[]
  payeeIds?: string[]
  accountIds?: string[]
  tagIds?: string[]
  filterId?: string | null
  /** Rows with no category at all — a report bucket's drill. See
   *  `DrillDownContext.noCategory` for why this is not `uncategorized`. */
  noCategory?: boolean
  dayOfWeek?: number
  /** Restrict to these activity classes, so the panel totals what the chart
   *  that opened it counted rather than every row of the same sign. */
  activityClasses?: string[]
  /** Restrict to a necessity tier's own rows (the report's served
   *  `necessity_tier`), whose membership categories alone cannot express. */
  necessityTier?: string
  /** Restrict to discretionary spending — the Discretionary report's own
   *  predicate, since its lines are cut by tag and class, not by category. */
  discretionary?: boolean
  /** Restrict to Dispensable spending — backend `DISPENSABLE_ROW`. */
  dispensable?: boolean
  /** Restrict to the rows a plan report counts as spent — backend
   *  `plan_rows.PLAN_SPENT_ROW`. */
  planSpent?: boolean
  limit?: number
  offset?: number
}

/** Budget-wide listing for report drill-downs. Always posted + cash-flow rows
 * so panel totals reconcile with the report aggregates being drilled into. */
/**
 * The drill-down listing's query string.
 *
 * Separate from the hook because it grew one `if` per axis until the linter
 * called it out — and because every omitted key means something: the server
 * reads an ABSENT `category_ids` as "no scope asked for" and an empty one as
 * "a scope that matched nothing", so a blank must never be sent as an empty
 * string. `csv` returns undefined for an empty list, and `params` drops
 * undefined keys.
 */
function drillDownParams(p: BudgetTransactionParams): Record<string, unknown> {
  const csv = (ids?: string[]) => (ids?.length ? ids.join(',') : undefined)
  return {
    start_date: p.startDate,
    end_date: p.endDate,
    scope: p.scope,
    posted_only: true,
    cash_flow_only: true,
    limit: p.limit ?? 200,
    offset: p.offset ?? 0,
    direction: p.direction || undefined,
    day_of_week: p.dayOfWeek ?? undefined,
    category_ids: csv(p.categoryIds),
    payee_ids: csv(p.payeeIds),
    account_ids: csv(p.accountIds),
    activity_classes: csv(p.activityClasses),
    necessity_tier: p.necessityTier || undefined,
    discretionary: p.discretionary || undefined,
    dispensable: p.dispensable || undefined,
    plan_spent: p.planSpent || undefined,
    no_category: p.noCategory || undefined,
    tag_ids: csv(p.tagIds),
    filter_id: p.filterId || undefined,
  }
}

export function useBudgetTransactions(
  budgetId: string | null,
  params: BudgetTransactionParams | null
) {
  return useQuery({
    queryKey: [ROOT.budgetTransactions, budgetId, params],
    queryFn: async () => {
      const { data } = await apiClient.get<BudgetTransactionsResponse>(
        `/${budgetId}/transactions`,
        { params: drillDownParams(params!) }
      )
      return data
    },
    enabled: !!budgetId && !!params,
    staleTime: 30_000,
  })
}

/** One row-peek query for the budget page's drill-ins, newest first.
 *
 *  Category scope uses leaf rows (categories live on split children); account
 *  scope uses parent rows (an account's register counts each split once, via
 *  its parent). `cardReserving` with an account is the card-reserve scope:
 *  the card rows a spending envelope claims (`txn_filters.CARD_RESERVING_ROW`),
 *  leaf rows, so a split charge lists by envelope.
 *
 *  `budgetMonth` ("YYYY-MM-01") is the month a row counts in for budget math
 *  (`txn_filters.BUDGET_MONTH`) — what Activity and a card's reserve both
 *  bucket by — never a calendar window: a late arrival dated in the import
 *  month counts in the month after, and a window listed it under the wrong
 *  figure. */
type PeekQueryScope = {
  categoryId?: string | null
  accountId?: string | null
  cardReserving?: boolean
}

function transactionsPeekQuery(
  budgetId: string | null,
  scope: PeekQueryScope,
  limit: number,
  budgetMonth: string | null
) {
  const { categoryId = null, accountId = null, cardReserving = false } = scope
  return {
    queryKey: [
      ROOT.transactionsPeek,
      budgetId,
      categoryId,
      accountId,
      cardReserving,
      limit,
      budgetMonth,
    ],
    queryFn: async () => {
      const leaf = !!categoryId || cardReserving
      const params: Record<string, unknown> = { scope: leaf ? 'leaf' : 'parent', limit }
      if (categoryId) params.category_ids = categoryId
      if (cardReserving) params.card_reserving = true
      if (accountId) params.account_ids = accountId
      if (budgetMonth) params.budget_month = budgetMonth
      // Only the account scope: a running total across accounts is not a
      // balance of anything, and the server refuses it there anyway.
      if (accountId && !leaf) params.running_balance = true
      const { data } = await apiClient.get<BudgetTransactionsResponse>(
        `/${budgetId}/transactions`,
        { params }
      )
      return data
    },
    enabled: !!budgetId && (!!categoryId || !!accountId),
    staleTime: 10_000,
  }
}

export function useTransactionsPeek(
  budgetId: string | null,
  scope: PeekQueryScope,
  limit: number,
  budgetMonth: string | null = null
) {
  return useQuery(transactionsPeekQuery(budgetId, scope, limit, budgetMonth))
}

/** The same listing for several budget months, one query each and in the
 *  order given — a card's reserve stepped back a month at a time. One query
 *  per month rather than a date range keeps each month exactly what that
 *  month's figure counts (`BUDGET_MONTH`, late arrivals and all). */
export function useTransactionsPeekMonths(
  budgetId: string | null,
  scope: PeekQueryScope,
  limit: number,
  months: string[]
) {
  return useQueries({
    queries: months.map((m) => transactionsPeekQuery(budgetId, scope, limit, m)),
  })
}

/** Recent transactions for a single payee across all accounts, newest first.
 * Used to preview what a payee actually is before merging it away. */
export function usePayeeTransactions(
  budgetId: string | null,
  payeeId: string | null,
  limit: number
) {
  return useQuery({
    queryKey: [ROOT.payeeTransactions, budgetId, payeeId, limit],
    queryFn: async () => {
      const { data } = await apiClient.get<BudgetTransactionsResponse>(
        `/${budgetId}/transactions`,
        { params: { payee_ids: payeeId, limit } }
      )
      return data
    },
    enabled: !!budgetId && !!payeeId,
    staleTime: 10_000,
  })
}

/** A create's or an edit's answer: the row as saved, and what became of the
 *  bank's copy of it when there was one. */
export type TransactionWriteResult = Transaction & { bank_match: BankMatch | null }

/** A saved row turned out to have a bank copy already in the register: the
 *  duplicate marks are stale, and the person is told — one row now stands
 *  where they may expect two. In the two hooks rather than at their eight
 *  call sites, so no editor can save a row and merge it in silence. Its own
 *  toast id: the call site's "added" toast, with its Undo, stays beside it. */
function afterBankMatch(qc: QueryClient, match: BankMatch | null) {
  const message = bankMatchMessage(match)
  if (message === null) return
  invalidateMatchLists(qc)
  toast(message, { id: 'bank-match', duration: 6000 })
}

export function useCreateTransaction(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (data: TransactionCreate) =>
      apiClient.post<TransactionWriteResult>(`/${budgetId}/transactions`, data).then((r) => r.data),
    onSuccess: (txn) => {
      afterBankMatch(qc, txn.bank_match)
      // A merge can touch a row in view on another account's register only
      // through a transfer, which is never merged unasked — so the account
      // that was written is still the only register to refetch.
      void invalidateAfterTransactionChange(qc, {
        budgetId,
        accountId: txn.account_id,
        transactionIds: [txn.id],
      })
    },
  })
}

/** PATCH body. Wider than `Transaction`: the transfer fields are instructions,
 *  not columns — see TransactionService.update. `transfer_account_id: null` is
 *  meaningful (break the link), so it must survive as an explicit null. */
export type TransactionUpdatePayload = Partial<Transaction> & {
  id: string
  transfer_account_id?: string | null
  transfer_partner_transaction_id?: string | null
  transfer_create_partner?: boolean
}

/** A PATCH's answer: the row as saved, and whether the request wrote
 *  anything. Only the server knows the second — it drops unchanged fields and
 *  records nothing for a no-op — and an editor that cannot tell a save from a
 *  no-op is how a dropped edit looked exactly like a kept one. */
export type TransactionUpdateResult = TransactionWriteResult & { changed: boolean }

export function useUpdateTransaction(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...data }: TransactionUpdatePayload) =>
      apiClient
        .patch<TransactionUpdateResult>(`/transactions/${id}`, data, {
          params: { budget_id: budgetId },
        })
        .then((r) => r.data),
    // A link/retarget/break writes the OTHER account's row too, so the
    // register goes wide rather than narrowing to `txn.account_id`.
    onSuccess: (txn) => {
      afterBankMatch(qc, txn.bank_match)
      void invalidateAfterTransactionChange(qc, { budgetId, transactionIds: [txn.id] })
    },
  })
}

/** Rows in `accountId` that could be this transaction's missing far leg.
 *
 *  Asked before linking so the user picks when it is ambiguous: the server
 *  refuses to guess (linking the wrong row moves the wrong money; creating a
 *  new one alongside the real far leg double-counts it). */
export function useTransferCandidates(
  budgetId: string,
  transactionId: string | null,
  accountId: string | null
) {
  return useQuery({
    queryKey: [ROOT.transferCandidates, budgetId, transactionId, accountId],
    queryFn: async () => {
      const { data } = await apiClient.get<Transaction[]>(
        `/transactions/${transactionId}/transfer-candidates`,
        { params: { budget_id: budgetId, account_id: accountId } }
      )
      return data
    },
    enabled: !!budgetId && !!transactionId && !!accountId,
    staleTime: 15_000,
  })
}

/** A split's lines. The register lists parent rows only — this is the one
 *  way a client sees what a split is made of, and what both split editors
 *  seed from. Never rebuild lines from a loaded page: a paginated register
 *  may not hold them, and an empty draft saved over a real split is how
 *  lines went "missing". */
export function useTransactionSplits(transactionId: string | null, enabled = true) {
  return useQuery({
    queryKey: [ROOT.transactionSplits, transactionId],
    queryFn: async () => {
      const { data } = await apiClient.get<Transaction[]>(`/transactions/${transactionId}/splits`)
      return data
    },
    enabled: !!transactionId && enabled,
    staleTime: 15_000,
  })
}

/** Many splits' lines at once, keyed by parent id — the register's "show
 *  split lines" view, which draws every split on the loaded page. The batch
 *  form of `useTransactionSplits`, served by the same loader, so the lines the
 *  register draws are the lines the split editor opens with.
 *
 *  **As fresh as the rows they hang under.** `rowsUpdatedAt` is the register
 *  query's `dataUpdatedAt`, and it is part of the key: every path that
 *  refreshes the register — a split save, an edit, a delete, undo, a sync, a
 *  category merge, each with its own invalidation list — refreshes these
 *  lines too, without a line added to any of those lists. Keyed under
 *  `transactionSplits` beside the one-split queries, so a sweep of that root
 *  reaches both. Ids are sorted so the key does not move with the sort order.
 *
 *  Sent as a POST because a page of ids outgrows a request line. */
export function useSplitLinesFor(
  budgetId: string,
  parentIds: readonly string[],
  enabled: boolean,
  rowsUpdatedAt: number
) {
  const ids = useMemo(() => [...parentIds].sort(), [parentIds])
  return useQuery({
    queryKey: [ROOT.transactionSplits, 'lines-for', budgetId, ids, rowsUpdatedAt],
    queryFn: async () => {
      const { data } = await apiClient.post<Record<string, Transaction[]>>(
        `/${budgetId}/transactions/split-lines`,
        { parent_ids: ids }
      )
      return data
    },
    enabled: enabled && !!budgetId && ids.length > 0,
    // A new page, or a refreshed register, keeps the lines already drawn on
    // screen until the next answer lands, rather than collapsing every split.
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  })
}

function invalidateAfterSplitChange(
  qc: ReturnType<typeof useQueryClient>,
  budgetId: string,
  txn: { id: string; account_id: string }
) {
  return invalidateAfterTransactionChange(qc, {
    budgetId,
    accountId: txn.account_id,
    transactionIds: [txn.id],
  })
}

export function useConvertToSplit(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, splits }: { id: string; splits: SplitCreate[] }) =>
      apiClient
        .post<Transaction>(
          `/transactions/${id}/split`,
          { splits },
          { params: { budget_id: budgetId } }
        )
        .then((r) => r.data),
    onSuccess: (txn) => void invalidateAfterSplitChange(qc, budgetId, txn),
  })
}

/** Edit an existing split's lines in place: lines with an `id` update, the
 *  rest are created, lines left out are removed. The parent — its identity,
 *  receipt, bank link, amount — is untouched. */
export function useReplaceSplits(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    // The account comes from the caller: one line ends the split and the
    // server returns no lines to read it from, yet the row moved category.
    //
    // `amount` corrects the split's total in the same change. It has to ride
    // with the lines: the total is their sum, so the server refuses to move
    // it on its own. Omitted, the total stays where it is.
    mutationFn: ({
      id,
      accountId,
      splits,
      amount,
    }: {
      id: string
      accountId: string
      splits: SplitCreate[]
      amount?: number
    }) =>
      apiClient
        .put<Transaction[]>(
          `/transactions/${id}/splits`,
          { splits, amount },
          { params: { budget_id: budgetId } }
        )
        .then(() => ({ id, account_id: accountId })),
    onSuccess: (txn) => void invalidateAfterSplitChange(qc, budgetId, txn),
  })
}

export function useDeleteTransaction(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, accountId }: { id: string; accountId: string }) => {
      const { data } = await apiClient.delete<{ batch_id: string }>(`/transactions/${id}`, {
        params: { budget_id: budgetId },
      })
      return { accountId, batchId: data.batch_id }
    },
    // The server refuses some deletes (a reconciled row, the far side of a
    // reconciled transfer). Without this the confirm dialog closed and
    // nothing happened.
    onError: (err) => toast.error(apiErrorMessage(err, 'Could not delete')),
    onSuccess: ({ accountId }) => {
      // Refetch, not invalidate: the deleted row has to leave the register on
      // the spot, whether or not the query is currently active.
      qc.refetchQueries({ queryKey: [ROOT.transactions, accountId] })
      void invalidateAfterTransactionChange(qc, { budgetId, accountId })
    },
  })
}

export function useBulkUpdateCleared(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      transactionIds,
      cleared,
      accountId,
    }: {
      transactionIds: string[]
      cleared: string
      accountId: string | null
    }) =>
      apiClient
        .patch<BulkActionResult>(`/${budgetId}/transactions/bulk-cleared`, {
          transaction_ids: transactionIds,
          cleared,
        })
        .then((r) => ({ accountId, result: r.data })),
    onSuccess: ({ accountId, result }) => {
      reportBulkFailures(result, 'updated')
      // Null account = all-accounts register: rows span accounts, so the
      // helper goes wide rather than narrowing the register and the counts.
      void invalidateAfterTransactionChange(qc, { budgetId, accountId })
    },
  })
}

export function useBulkCategorize(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      transactionIds,
      categoryId,
      accountId,
    }: {
      transactionIds: string[]
      categoryId: string
      accountId: string | null
    }) =>
      apiClient
        .patch<BulkActionResult>(`/${budgetId}/transactions/bulk-categorize`, {
          transaction_ids: transactionIds,
          category_id: categoryId,
        })
        .then((r) => ({ accountId, result: r.data })),
    onSuccess: ({ accountId, result }, { transactionIds }) => {
      reportBulkFailures(result, 'categorized')
      void invalidateAfterTransactionChange(qc, { budgetId, accountId, transactionIds })
    },
  })
}

export function useBulkDeleteTransactions(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      transactionIds,
      accountId,
    }: {
      transactionIds: string[]
      accountId: string | null
    }) => {
      const { data } = await apiClient.post<BulkActionResult>(
        `/${budgetId}/transactions/bulk-delete`,
        { transaction_ids: transactionIds }
      )
      return { accountId, result: data }
    },
    onSuccess: ({ accountId, result }) => {
      reportBulkFailures(result, 'deleted')
      // Refetch, not invalidate: the deleted rows have to leave the register
      // on the spot.
      qc.refetchQueries({
        queryKey: accountId ? [ROOT.transactions, accountId] : [ROOT.transactions],
      })
      void invalidateAfterTransactionChange(qc, { budgetId, accountId })
    },
  })
}

export function useUnreconcileTransaction(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiClient
        .post<Transaction>(`/transactions/${id}/unreconcile`, null, {
          params: { budget_id: budgetId },
        })
        .then((r) => r.data),
    // Unreconciling moves the account's cleared balance, so `budgetMonth` and
    // `accounts` have to go too — this copy refreshed neither, and Ready to
    // Assign stayed wrong while the register looked right.
    onSuccess: (txn) =>
      void invalidateAfterTransactionChange(qc, {
        budgetId,
        accountId: txn.account_id,
        transactionIds: [txn.id],
      }),
  })
}

/** Rows waiting on a look, split by why. Served the same for a budget and
 *  for one account; `total` counts a row that is both once. */
export interface PendingReviewCounts {
  unapproved_only: number
  uncategorized_only: number
  both: number
  total: number
  unapproved: number
  uncategorized: number
}

export function usePendingReviewCount(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.pendingReviewCount, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<PendingReviewCounts>(
        `/${budgetId}/transactions/pending-review-count`
      )
      return data
    },
    enabled: !!budgetId,
    staleTime: 15_000,
  })
}

export function usePendingReviewCountForAccount(accountId: string | null) {
  return useQuery({
    queryKey: [ROOT.pendingReviewCountAccount, accountId],
    queryFn: async () => {
      const { data } = await apiClient.get<PendingReviewCounts>(
        `/accounts/${accountId}/pending-review-count`
      )
      return data
    },
    enabled: !!accountId,
    staleTime: 15_000,
  })
}

export function useBulkApprove(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      transactionIds,
      accountId,
    }: {
      transactionIds: string[]
      accountId: string | null
    }) =>
      apiClient
        .patch<BulkActionResult>(`/${budgetId}/transactions/bulk-approve`, {
          transaction_ids: transactionIds,
        })
        .then((r) => ({ accountId, result: r.data })),
    onSuccess: ({ accountId, result }, { transactionIds }) => {
      reportBulkFailures(result, 'approved')
      void invalidateAfterTransactionChange(qc, { budgetId, accountId, transactionIds })
    },
  })
}

/**
 * What merging these two would leave behind, for these picks — the server's
 * own answer (`TransactionService.preview_merge`), built from the same
 * preparation the merge writes from. A read; it is a POST only because its
 * arguments are the merge's own body.
 *
 * A merge the server would refuse is an error here, carrying the reason, so
 * the dialog can say why before anyone presses Merge. The last answer stays
 * on screen while a new pick is worked out, so the result does not blink.
 */
export function useMergePreview(
  budgetId: string | null,
  transactionIds: readonly [string, string] | null,
  keep: MergeKeep
) {
  return useQuery({
    queryKey: [ROOT.mergePreview, budgetId, transactionIds, keep],
    queryFn: async () => {
      const { data } = await apiClient.post<MergePreview>(
        `/${budgetId}/transactions/merge/preview`,
        { transaction_ids: transactionIds, keep }
      )
      return data
    },
    enabled: !!budgetId && !!transactionIds,
    placeholderData: keepPreviousData,
    // A refusal is an answer, not a blip: asking again says the same thing.
    retry: false,
    // The rows can change under an open dialog (a sync, another tab).
    staleTime: 0,
    gcTime: 0,
  })
}

export function useMergeTransactions(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      transactionIds,
      survivorId,
      keep,
    }: {
      transactionIds: string[]
      survivorId?: string
      /** The picks the preview was showing — the same body it was asked with. */
      keep?: MergeKeep
    }) =>
      apiClient
        .post<Transaction>(`/${budgetId}/transactions/merge`, {
          transaction_ids: transactionIds,
          survivor_id: survivorId ?? null,
          keep: keep ?? null,
        })
        .then((r) => r.data),
    onSuccess: (txn, { transactionIds }) => {
      // Merge-specific: the rows it absorbed were this row's own duplicates.
      qc.invalidateQueries({ queryKey: [ROOT.similarTransactions] })
      // Both ids, not just the survivor's: the row that lost gave up its
      // receipts and was soft-deleted, so its own per-row caches are stale
      // too — and the survivor's are only half the story.
      void invalidateAfterTransactionChange(qc, {
        budgetId,
        accountId: txn.account_id,
        transactionIds: [...new Set([txn.id, ...transactionIds])],
      })
    },
  })
}

export function useSimilarTransactions(
  accountId: string | null,
  amount: number | null,
  txnDate: string | null,
  excludeId: string | null
) {
  return useQuery({
    queryKey: [ROOT.similarTransactions, accountId, amount, txnDate, excludeId],
    queryFn: async () => {
      const params: Record<string, unknown> = { amount, date: txnDate }
      if (excludeId) params.exclude_id = excludeId
      const { data } = await apiClient.get<SimilarTransaction[]>(
        `/accounts/${accountId}/transactions/similar`,
        { params }
      )
      return data
    },
    enabled: !!accountId && amount !== null && amount !== 0 && !!txnDate,
    staleTime: 30_000,
  })
}

/** Fetch a single transaction by ID — powers the review handoff when an AI job completes. */
export function useTransaction(transactionId: string | null) {
  return useQuery({
    queryKey: [ROOT.transaction, transactionId],
    queryFn: async () => {
      const { data } = await apiClient.get<Transaction>(`/transactions/${transactionId}`)
      return data
    },
    enabled: !!transactionId,
  })
}

export interface TransactionClassification {
  /** Null for a split whose lines do not share one class; `label` reads
   *  "Split". Served — see `activity_class.rolled_up_classes`. */
  activity_class: string | null
  label: string
  reason: string
  explanation: string
}

/** Why a transaction counts the way it does in reports. Fetched on demand —
 *  the class is derived per row, so it is not carried on list responses. */
export function useTransactionClassification(transactionId: string | null) {
  return useQuery({
    queryKey: [ROOT.transactionClassification, transactionId],
    queryFn: async () => {
      const { data } = await apiClient.get<TransactionClassification>(
        `/transactions/${transactionId}/classification`
      )
      return data
    },
    enabled: !!transactionId,
    staleTime: 30_000,
  })
}
