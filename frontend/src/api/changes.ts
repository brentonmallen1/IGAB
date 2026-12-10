/**
 * Change history and undo API hooks.
 *
 * A "change" is an atomic user-visible mutation (create/update/delete/approve/merge)
 * recorded by the backend. Batched operations (e.g. bulk delete, transfers, splits)
 * share a batch_id so they can be undone together.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { apiClient } from './client'
import { invalidateAfterAttachmentChange } from './invalidateAfterAttachmentChange'
import { invalidateAfterCategoryChange } from './invalidateAfterCategoryChange'
import { invalidateAfterMoneyMove } from './invalidateAfterMoneyMove'
import { invalidateAfterReportSettings } from './reports'
import { ROOT } from './queryKeys'
import { invalidateAfterCardEndingChange } from './cardEndings'

export interface Change {
  id: string
  /** The log's one total order, newest highest. */
  seq: number
  /** `budget` appears only as the subject of a `reorder` of its groups.
   *  `wishlist_project` and `wishlist` (a reorder of wishes or projects) are
   *  only ever on rows written before the wishlist's rebuild: nothing writes
   *  them now, but the log keeps them, so they stay nameable. */
  entity_type:
    | 'transaction'
    | 'payee'
    | 'category'
    | 'category_group'
    | 'assignment'
    | 'budget'
    | 'wishlist_item'
    | 'wishlist_tag'
    | 'wishlist_item_tags'
    | 'wishlist_project'
    | 'wishlist'
    | 'category_target'
    | 'liability'
    | 'liability_snapshot'
    | 'asset'
    | 'asset_value'
    | 'property_profile'
    | 'property_settings'
    | 'wish_price'
    | 'scheduled_transaction'
    | 'budget_view'
    | 'budget_filter'
    | 'tag'
    | 'category_tags'
    | 'payee_tags'
    | 'account'
    | 'account_type'
    | 'reconciliation'
    | 'transaction_match'
    | 'category_plan'
    | 'guide_state'
    | 'guide_binding'
    | 'budget_member'
    | 'attachment'
    | 'card_ending'
  entity_id: string
  action:
    | 'create'
    | 'update'
    | 'delete'
    | 'approve'
    | 'import'
    | 'merge'
    | 'reorder'
    | 'archive'
    | 'unarchive'
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  batch_id: string | null
  source: 'manual' | 'import' | 'ai' | 'system'
  undone_at: string | null
  /** Redo-stack order: the undone row with the highest value is the redo
   *  head. Null while live. */
  undo_seq: number | null
  created_at: string
  /** Actor — null for system/AI changes. */
  user_id: string | null
  user_display_name: string | null
}

interface ChangesResponse {
  changes: Change[]
  total: number
  /** id → display name for every reference this page's snapshots carry —
   *  resolved server-side, so entities deleted since still name themselves. */
  names: Record<string, string>
}

export interface UndoResponse {
  undone_change_ids: string[]
  /** Rows the undo deliberately left alone — only ever the envelopes of a
   *  bulk assign or Cover Overspending that were assigned by hand since. */
  skipped_change_ids: string[]
}

/** What ⌘Z undid — served with the result so the toast needs no second fetch. */
export interface UndoLatestResponse extends UndoResponse {
  action: Change['action']
  entity_type: Change['entity_type']
}

// Query key factory for cache invalidation
export const changesKeys = {
  all: [ROOT.changes] as const,
  budget: (budgetId: string) => [...changesKeys.all, budgetId] as const,
}

/**
 * What an Undo button points at.
 *
 * `batch` and `change` are precise — the row(s) the action wrote, addressed
 * by id. `latest` is the newest live manual change, which is what ⌘Z undoes;
 * it is right only while nothing else has been done since, which is why a
 * toast that carries it also carries the head it saw (see useUndoToast).
 */
export type UndoTarget = { batch: string } | { change: string } | 'latest'

function undoPath(budgetId: string, target: UndoTarget): string {
  if (target === 'latest') return `/${budgetId}/changes/undo`
  if ('batch' in target) return `/${budgetId}/changes/batch/${target.batch}/undo`
  return `/${budgetId}/changes/${target.change}/undo`
}

/**
 * The one undo. ⌘Z, the header buttons, the More sheet and every toast's
 * Undo call this; it owns the endpoints and the invalidation, so the four
 * cannot drift apart the way the shadow stack once did (see useUndoRedo).
 * Throws on a 409 like any other request — `conflictMessage` reads the
 * server's sentence out of it.
 */
export async function performUndo(
  qc: ReturnType<typeof useQueryClient>,
  budgetId: string,
  target: UndoTarget,
  accountId?: string | null
): Promise<UndoLatestResponse | UndoResponse> {
  const { data } = await apiClient.post<UndoLatestResponse | UndoResponse>(
    undoPath(budgetId, target)
  )
  qc.invalidateQueries({ queryKey: changesKeys.budget(budgetId) })
  invalidateAfterUndo(qc, budgetId, accountId)
  return data
}

/** The message inside a 409's structured detail, if the error carries one. */
export function conflictMessage(err: unknown): string | undefined {
  const detail = (err as { response?: { data?: { detail?: { message?: string } | string } } })
    ?.response?.data?.detail
  return typeof detail === 'string' ? detail : detail?.message
}

/**
 * The newest change's `seq`, or 0 for an empty log. A toast whose Undo
 * means "the latest change" remembers this when it is shown and refuses to
 * fire once the head has moved — otherwise a 5-second-old Undo could take
 * back an inline edit made a moment ago instead of the delete it names.
 */
export async function fetchChangeHead(budgetId: string): Promise<number> {
  const { data } = await apiClient.get<ChangesResponse>(`/${budgetId}/changes`, {
    params: { limit: 1, offset: 0 },
  })
  return data.changes.reduce((max, c) => Math.max(max, c.seq), 0)
}

export function useChanges(budgetId: string | null, limit = 50, offset = 0) {
  return useQuery({
    queryKey: [...changesKeys.budget(budgetId ?? ''), { limit, offset }],
    queryFn: async () => {
      const { data } = await apiClient.get<ChangesResponse>(`/${budgetId}/changes`, {
        params: { limit, offset },
      })
      return data
    },
    enabled: !!budgetId,
  })
}

/**
 * Undo a single change (or the whole batch if this change belongs to one).
 *
 * Use `onSuccess` of the returned mutation to invalidate any UI-specific queries
 * (transaction lists, budget month, etc). This hook handles the changes cache
 * and shows a toast on error.
 */
export function useUndoChange(budgetId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ changeId, force = false }: { changeId: string; force?: boolean }) => {
      const { data } = await apiClient.post<UndoResponse>(
        `/${budgetId}/changes/${changeId}/undo`,
        null,
        { params: { force } }
      )
      return data
    },
    onSuccess: () => {
      // Invalidate changes list so undone_at updates
      qc.invalidateQueries({ queryKey: changesKeys.budget(budgetId) })
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Could not undo this change'
      toast.error(message)
    },
  })
}

/**
 * Undo an entire batch of changes.
 *
 * Prefer useUndoChange (by changeId) when you only have a single change reference;
 * this is for explicit batch-undo UI (e.g. "Undo import").
 */
export function useUndoBatch(budgetId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({ batchId, force = false }: { batchId: string; force?: boolean }) => {
      const { data } = await apiClient.post<UndoResponse>(
        `/${budgetId}/changes/batch/${batchId}/undo`,
        null,
        { params: { force } }
      )
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: changesKeys.budget(budgetId) })
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Could not undo this batch'
      toast.error(message)
    },
  })
}

/**
 * Undo everything recorded after this change — the Activity page's line
 * between two entries, where the id passed is the newest entry BELOW it.
 *
 * `dryRun` asks what would go without touching anything, so the confirmation
 * counts with the same query that does the work rather than a second one that
 * could disagree with it.
 */
export function useUndoNewer(budgetId: string) {
  const qc = useQueryClient()

  return useMutation({
    mutationFn: async ({
      changeId,
      dryRun = false,
      force = false,
    }: {
      changeId: string
      dryRun?: boolean
      force?: boolean
    }) => {
      const { data } = await apiClient.post<UndoResponse>(
        `/${budgetId}/changes/${changeId}/undo-newer`,
        null,
        { params: { dry_run: dryRun, force } }
      )
      return data
    },
    onSuccess: (_data, variables) => {
      if (!variables.dryRun) {
        qc.invalidateQueries({ queryKey: changesKeys.budget(budgetId) })
      }
    },
  })
}

/**
 * Invalidate all data that might be affected by an undo operation.
 *
 * Call this from component-level onSuccess handlers after using useUndoChange
 * or useUndoBatch. The queries to invalidate depend on what kind of entity
 * was undone; this helper invalidates everything conservatively.
 */
export function invalidateAfterUndo(
  qc: ReturnType<typeof useQueryClient>,
  budgetId: string,
  accountId?: string | null
) {
  // Transaction data
  if (accountId) {
    qc.refetchQueries({ queryKey: [ROOT.transactions, accountId] })
  } else {
    qc.invalidateQueries({ queryKey: [ROOT.transactions] })
  }
  qc.invalidateQueries({ queryKey: [ROOT.allTransactions] })
  qc.invalidateQueries({ queryKey: [ROOT.budgetTransactions] })
  qc.invalidateQueries({ queryKey: [ROOT.transactionsPeek] })
  qc.invalidateQueries({ queryKey: [ROOT.payeeTransactions] })

  // Budget/assignment data. The money keys live in one list rather than a
  // second spelling of it here: undoing a bulk assign or Cover Overspending
  // has to stale exactly what applying them staled, and while this file kept
  // its own shorter version it did not — the hero, the overspent pill and the
  // preview all kept showing the undone operation's figures.
  invalidateAfterMoneyMove(qc, budgetId)
  qc.invalidateQueries({ queryKey: [ROOT.accounts, budgetId] })

  // Payee data
  qc.invalidateQueries({ queryKey: [ROOT.payees, budgetId] })
  // No duplicate-payee entry: `useFetchPayeeDuplicates` is a mutation that
  // holds its result in component state, so there is no cache to refresh.
  // `['duplicatePayees']` was invalidated here and answered by nothing.

  // Category data. Undoing a category delete restores the category, its
  // transactions, its assignments and its view placements at once, so this
  // borrows the delete's own list rather than keeping a second, shorter one
  // here — which is how `['category-groups']` sat here for months quietly
  // refreshing nothing (the real key is `['categoryGroups']`).
  invalidateAfterCategoryChange(qc, budgetId)

  // Review counts
  qc.invalidateQueries({ queryKey: [ROOT.pendingReviewCount] })
  if (accountId) {
    qc.invalidateQueries({ queryKey: [ROOT.pendingReviewCountAccount, accountId] })
  }

  // Wishlist: items, their tags and the list's figures all live under one key.
  qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
  // A wish's price history: undoing a price entered by hand.
  qc.invalidateQueries({ queryKey: [ROOT.wishReadings, budgetId] })

  // Targets — never in invalidateAfterCategoryChange, so listed here.
  qc.invalidateQueries({ queryKey: [ROOT.target] })
  qc.invalidateQueries({ queryKey: [ROOT.targets] })

  // Debts and assets, including their balance/value histories.
  qc.invalidateQueries({ queryKey: [ROOT.liabilities] })
  qc.invalidateQueries({ queryKey: [ROOT.liabilityAmortization] })
  qc.invalidateQueries({ queryKey: [ROOT.assets] })
  qc.invalidateQueries({ queryKey: [ROOT.assetValues] })
  // A house's address and readings, and the budget's property-value settings.
  qc.invalidateQueries({ queryKey: [ROOT.assetProperty] })
  qc.invalidateQueries({ queryKey: [ROOT.propertySettings] })

  // Tags and their memberships.
  qc.invalidateQueries({ queryKey: [ROOT.tags] })
  qc.invalidateQueries({ queryKey: [ROOT.tagSuggestions] })

  // Accounts and their types (ROOT.accounts is budget-scoped above).
  qc.invalidateQueries({ queryKey: [ROOT.accountTypes] })
  qc.invalidateQueries({ queryKey: [ROOT.accountHygiene] })
  qc.invalidateQueries({ queryKey: [ROOT.cardTimeline] })
  qc.invalidateQueries({ queryKey: [ROOT.scheduledTransactions] })

  // Reconciliation state and duplicate-match reviews.
  qc.invalidateQueries({ queryKey: [ROOT.reconcileStatus] })
  qc.invalidateQueries({ queryKey: [ROOT.reconcileHistory] })
  qc.invalidateQueries({ queryKey: [ROOT.simplefinMatches] })
  qc.invalidateQueries({ queryKey: [ROOT.pendingMatchesAccount] })

  // Card endings, and the AI jobs that serve which account's card paid.
  invalidateAfterCardEndingChange(qc, budgetId)

  // Category planner documents.
  qc.invalidateQueries({ queryKey: [ROOT.categoryPlans] })

  // Guide state, budget settings, and membership.
  qc.invalidateQueries({ queryKey: [ROOT.guide] })
  qc.invalidateQueries({ queryKey: [ROOT.guideCandidates] })
  qc.invalidateQueries({ queryKey: [ROOT.guideCheckup] })
  qc.invalidateQueries({ queryKey: [ROOT.guideSignals] })
  // A report setting is guide state too, and it moves the essentials figure.
  invalidateAfterReportSettings(qc, budgetId)
  // So is a dismissed card-bill reminder: undoing one brings the banner back.
  qc.invalidateQueries({ queryKey: [ROOT.cardDueDismissals, budgetId] })
  qc.invalidateQueries({ queryKey: [ROOT.budgets] })
  qc.invalidateQueries({ queryKey: [ROOT.budgetMembers] })
  qc.invalidateQueries({ queryKey: [ROOT.importSummary] })

  // Receipts. Undoing a merge moves them back off the survivor, so the same
  // pair the merge itself refreshes has to run here — one list, not two.
  void invalidateAfterAttachmentChange(qc)
}
