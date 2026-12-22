import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { invalidateAfterImport } from './invalidateAfterImport'
import { invalidateAfterTransactionChange } from './invalidateAfterTransactionChange'
import { METERED_QUERY } from './meteredQuery'
import type {
  MergeKeep,
  SimpleFINConfig,
  SimpleFINConnection,
  SimpleFINRateLimitStatus,
  SyncResult,
  TransactionMatch,
} from '../types'
import { ROOT } from './queryKeys'
import { parseApiDecimal, type FormatMoney } from '../utils/money'

/**
 * Whether the server can run bank sync. Asked before the setup form is shown:
 * a SimpleFIN setup token is single-use, so a misconfigured server has to say
 * so before the user spends one on it.
 */
export function useSimpleFINConfig() {
  return useQuery({
    queryKey: [ROOT.simplefinConfig],
    queryFn: async () => {
      const { data } = await apiClient.get<SimpleFINConfig>('/simplefin/config')
      return data
    },
    staleTime: 60_000,
  })
}

/** The budget's bank connections — the same list for every member. */
export function useSimpleFINConnections(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.simplefinConnections, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<SimpleFINConnection[]>('/simplefin/connections', {
        params: { budget_id: budgetId },
      })
      return data
    },
    enabled: !!budgetId,
    staleTime: 30_000,
  })
}

/**
 * How a connection is named where several are listed. A connection carries no
 * name of its own (the bridge gives none), so it is its place in the budget's
 * list, oldest first — the order the server serves it in.
 */
export function connectionLabel(index: number): string {
  return `Bank connection ${index + 1}`
}

/** Each connection's label by id, where several are listed — none when the
 *  budget has one, as the SimpleFIN panel shows none then. */
export function connectionNames(connections: readonly { id: string }[]): Map<string, string> {
  if (connections.length < 2) return new Map()
  return new Map(connections.map((c, i) => [c.id, connectionLabel(i)]))
}

export function useSimpleFINRateLimitStatus(connectionId: string | null) {
  return useQuery({
    queryKey: [ROOT.simplefinRateLimit, connectionId],
    queryFn: async () => {
      const { data } = await apiClient.get<SimpleFINRateLimitStatus>(
        `/simplefin/connections/${connectionId}/status`
      )
      return data
    },
    enabled: !!connectionId,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchInterval: 30_000,
  })
}

/** Connect a bank to this budget. Any member may. */
export function useSetupSimpleFIN(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (setup_token: string) =>
      apiClient
        .post<SimpleFINConnection>(
          '/simplefin/setup',
          { setup_token },
          { params: { budget_id: budgetId } }
        )
        .then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
      // The budget's only connection takes the accounts that named none.
      qc.invalidateQueries({ queryKey: [ROOT.accounts] })
    },
  })
}

export function useUpdateSimpleFINConnection() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      ...updates
    }: {
      id: string
      sync_enabled?: boolean
      /** Omit to leave the schedule alone; [] turns it off. */
      sync_hours?: number[]
    }) =>
      apiClient
        .put<SimpleFINConnection>(`/simplefin/connections/${id}`, updates)
        .then((r) => r.data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
    },
  })
}

export function useDeleteSimpleFINConnection() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/simplefin/connections/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
      // Its accounts name no connection now, or the one that is left.
      qc.invalidateQueries({ queryKey: [ROOT.accounts] })
    },
  })
}

/**
 * Sync one account now, through the connection that serves it — which the
 * server resolves (and refuses with its reason when it cannot yet say).
 * Every page used to send the budget's first connection instead.
 */
export function useSyncSimpleFINAccount(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (accountId: string) =>
      apiClient.post<SyncResult>(`/accounts/${accountId}/simplefin-sync`).then((r) => r.data),
    onSuccess: () => {
      // A sync is an import: rows, payees it created, balances, budget math,
      // hygiene — the shared sweep covers what per-key lists kept missing
      // (new payees rendered "—" until their staleTime lapsed).
      invalidateAfterImport(qc, budgetId)
      qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
      qc.invalidateQueries({ queryKey: [ROOT.simplefinRateLimit] })
      qc.invalidateQueries({ queryKey: [ROOT.simplefinMatches] })
      qc.invalidateQueries({ queryKey: [ROOT.syncHealth] })
    },
  })
}

/** An account whose bank link the feed no longer offers. */
export interface OrphanedLink {
  account_id: string
  account_name: string
  stored_simplefin_id: string
  suggested_feed_id: string | null
  suggested_feed_name: string | null
  /** The bridge reported an institution needing re-authentication and
   *  offered no replacement: the account is unreachable, not gone. */
  may_need_auth?: boolean
  /** The connection whose feed it was judged against — the one the suggested
   *  replacement belongs to. Set where it is served on its own (sync health). */
  connection_id?: string | null
  /** The run that found it, where the health check serves it. */
  run_id?: string | null
}

/** What an orphaned link asks of the person, in one clause. */
export function describeOrphanFix(o: OrphanedLink): string {
  if (o.suggested_feed_name) return `relink to "${o.suggested_feed_name}"`
  if (o.may_need_auth) return 'an institution needs re-authenticating at the SimpleFIN bridge'
  return 'relink in account settings'
}

/** One entry from the bridge's `errlist`. `con.auth` means re-authentication. */
export interface BankError {
  code: string
  message: string
  connection_id: string | null
  /** A sign-in lapse, which needs a person; every other code (the 90-day
   *  range cap) is a note. Served (`domain/sync_attention.is_auth_error`). */
  needs_auth: boolean
  /** On a `con.auth`: the accounts behind the lapsed connection. The error
   *  names the bridge's connection, which only the server can tie to accounts
   *  (`simplefin_service._bank_error_records`). Empty on runs recorded before
   *  it was kept. */
  account_ids?: string[]
  /** The run that found it, where the health check serves it. */
  run_id?: string | null
}

/**
 * A reconciled account whose ledger disagrees with the bank after a sync.
 * The sync's own admission that something did not arrive — the number that
 * would have named a missing $1,240.17 the hour it happened, had anything
 * said it aloud. Amounts are the server's canonical strings.
 */
export interface BalanceDrift {
  account_id: string
  account_name: string
  bank_balance: string
  ledger_cleared_balance: string
  /** The run that found it, where the health check serves it. */
  run_id?: string | null
}

export interface ConnectionSyncOutcome {
  connection_id: string
  imported: number
  skipped: number
  adopted: number
  error: string | null
  orphaned_links: OrphanedLink[]
  bank_errors: BankError[]
  balance_drift: BalanceDrift[]
  /** Opening balances the run declined to write, one sentence each. A first
   *  sync that would have left a liability holding money — see the server's
   *  `domain/bank_balance.anchor_verdict`. Rare and serious: it is the one
   *  outcome the drift line cannot report, because an anchor is the row that
   *  defines drift to be zero. */
  refused_anchors?: string[]
  /** First syncs that wrote no opening balance because the account already
   *  held rows from before the fetch window, one sentence each (server:
   *  `domain/bank_balance.describe_skipped_anchor`). Informational, never a
   *  fault: the person's own history needs no stand-in, and any gap is
   *  reconcile's to settle. */
  anchors_skipped_for_history?: string[]
}

export interface SyncAllResult {
  imported: number
  skipped: number
  /** Why rows were skipped, keyed by `SkipReason`. See formatSyncSummary. */
  skip_reasons?: Record<string, number>
  matched: number
  adopted: number
  review_queued: number
  cleared: number
  /** Pending holds the bank dropped, which the sync removed. */
  removed_pending: number
  /** Rows the bank no longer reports that the sync kept: a row the person
   *  typed against a hold that vanished, or a posted row whose id is gone
   *  (server: `domain/bank_absence`). */
  kept_unreported: number
  connections: ConnectionSyncOutcome[]
}

/**
 * Sync every connection, not just the first one.
 *
 * The Accounts page's "Sync All" posted to `connections[0]`, so a household
 * with two banks only ever synced one of them from it. The loop lives on the
 * server, where the rate limit and the connection list already are, and this
 * is what the Accounts page, the sidebar and the command palette all call.
 */
export function useSyncAllSimpleFIN(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.post<SyncAllResult>(`/${budgetId}/simplefin/sync-all`)
      return data
    },
    onSuccess: () => {
      // A sync is an import — same sweep the single-connection sync uses.
      invalidateAfterImport(qc, budgetId)
      qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
      qc.invalidateQueries({ queryKey: [ROOT.simplefinRateLimit] })
      qc.invalidateQueries({ queryKey: [ROOT.simplefinMatches] })
    },
  })
}

/**
 * One sentence for what a sync did, so the three places that can start one
 * cannot describe the same run differently.
 *
 * A broken bank link leads, because it is the only outcome here the user can
 * act on and the only one that means an account has silently stopped
 * importing. This message used to read "Imported 0, skipped 586" for exactly
 * that situation — indistinguishable from a quiet morning with nothing new,
 * which is how it went unnoticed for nine days.
 *
 * Errors are counted rather than listed: with several connections the message
 * has to stay a line long, and the connection carries its own error for the
 * settings page to show in full.
 */
export function formatSyncSummary(
  result: SyncAllResult | SyncResult,
  formatMoney: FormatMoney
): string {
  return formatSyncAll('connections' in result ? result : asSyncAll(result), formatMoney)
}

/**
 * A single-connection sync, in the shape of a sync-all of one. The account
 * page used to compose its own line for these — "Imported 0, skipped 586"
 * lived on after the sidebar's copy learned to name a broken link.
 */
function asSyncAll(result: SyncResult): SyncAllResult {
  return {
    imported: result.imported,
    skipped: result.skipped,
    skip_reasons: result.skip_reasons,
    matched: result.matched,
    adopted: result.adopted,
    review_queued: result.review_queued,
    cleared: result.cleared,
    removed_pending: result.removed_pending,
    kept_unreported: result.kept_unreported,
    connections: [
      {
        connection_id: '',
        imported: result.imported,
        skipped: result.skipped,
        adopted: result.adopted,
        error: result.error,
        orphaned_links: result.orphaned_links ?? [],
        bank_errors: result.bank_errors ?? [],
        balance_drift: result.balance_drift ?? [],
        refused_anchors: result.refused_anchors ?? [],
        anchors_skipped_for_history: result.anchors_skipped_for_history ?? [],
      },
    ],
  }
}

function formatSyncAll(result: SyncAllResult, formatMoney: FormatMoney): string {
  const orphans = result.connections.flatMap((c) => c.orphaned_links ?? [])
  if (orphans.length > 0) {
    const names = orphans.map((o) => o.account_name)
    const who = names.length === 1 ? names[0] : `${names.length} accounts`
    if (orphans.every((o) => o.may_need_auth)) {
      return `${who} could not be reached — an institution needs re-authenticating at the SimpleFIN bridge`
    }
    return `${who} no longer match an account at the bank — relink to resume importing`
  }

  const needsAuth = result.connections
    .flatMap((c) => c.bank_errors ?? [])
    .filter((e) => e.needs_auth)
  if (needsAuth.length > 0 && result.imported === 0) {
    const who = needsAuth.length === 1 ? 'A bank' : `${needsAuth.length} banks`
    return `${who} needs re-authenticating — see SimpleFIN in Settings`
  }

  const failed = result.connections.filter((c) => c.error).length
  const parts = [`Imported ${result.imported}`]
  if (result.adopted) parts.push(`re-linked ${result.adopted} existing`)
  if (result.matched) parts.push(`matched ${result.matched}`)
  if (result.cleared) parts.push(`cleared ${result.cleared}`)
  if (result.review_queued) parts.push(`${result.review_queued} need review`)
  parts.push(describeNoLongerAtBank(result.removed_pending, result.kept_unreported))
  // "Nothing new" is the honest reading when every skip was a row already
  // filed, and it is what the benign case actually means.
  parts.push(describeSkips(result))
  let summary = parts.filter(Boolean).join(', ')
  if (failed > 0) {
    const banks = failed === 1 ? '1 connection' : `${failed} connections`
    summary = `${summary} — ${banks} could not sync`
  }
  const fault = describeFault(result, formatMoney)
  if (fault) return `${summary} — ${fault}`
  // Only when nothing is wrong: it is a note, and a fault outranks a note.
  const note = describeSkippedAnchors(
    result.connections.flatMap((c) => c.anchors_skipped_for_history ?? [])
  )
  return note ? `${summary} — ${note}` : summary
}

/**
 * Rows the bank stopped reporting, as a clause: "2 pending holds dropped off,
 * 1 row no longer at the bank". Empty when there were none. Shared by the
 * sync toast and the sync log so the two cannot word it differently; the
 * accounts page lists the rows themselves, with Restore and Delete.
 */
export function describeNoLongerAtBank(removed: number, kept: number): string {
  const parts: string[] = []
  if (removed > 0) parts.push(`${removed} pending hold${removed === 1 ? '' : 's'} dropped off`)
  if (kept > 0) parts.push(`${kept} row${kept === 1 ? '' : 's'} no longer at the bank`)
  return parts.join(', ')
}

/**
 * First syncs that wrote no opening balance because the account already had
 * history — a YNAB migration, years typed by hand. One sentence is the
 * server's own, shown whole; several are counted, because this line has to
 * stay a line long. Shared by the sync toast and the sync log so the two
 * cannot word it differently.
 */
export function describeSkippedAnchors(notes: string[]): string {
  if (notes.length === 0) return ''
  if (notes.length === 1) return notes[0]
  return (
    `${notes.length} accounts already had history from before they were linked, ` +
    'so no opening balances were written'
  )
}

/**
 * What the run got wrong, for after its counts — never instead of them: an
 * import of 24 rows that still left an account off from the bank is both
 * things at once.
 *
 * A refused opening balance leads. The run DECLINED to write something,
 * which outranks a gap it merely observed, and it is the one outcome drift
 * can never report — an anchor is the row that defines drift to be zero, so
 * that check would be reading its own output.
 */
function describeFault(result: SyncAllResult, formatMoney: FormatMoney): string {
  const refused = result.connections.flatMap((c) => c.refused_anchors ?? [])
  if (refused.length > 0) {
    const who = refused.length === 1 ? 'An account' : `${refused.length} accounts`
    return `${who} could not be given an opening balance; see the sync log`
  }
  return describeDrift(
    result.connections.flatMap((c) => c.balance_drift ?? []),
    formatMoney
  )
}

/**
 * The gap between a reconciled account's ledger and its bank, in one clause.
 * The caller's formatter words the figure: printed raw, it showed in privacy
 * mode and in the browser's separators rather than the budget's.
 */
export function describeDrift(drifts: BalanceDrift[], formatMoney: FormatMoney): string {
  if (drifts.length === 0) return ''
  if (drifts.length > 1) return `${drifts.length} accounts are off from what the bank reports`
  const [d] = drifts
  const gap = Math.abs(parseApiDecimal(d.bank_balance) - parseApiDecimal(d.ledger_cleared_balance))
  return `${d.account_name} is off from the bank by ${formatMoney(gap)} — something may not have been pulled in`
}

/** The `skipped` half of the summary, in the terms the count actually means. */
function describeSkips(result: SyncAllResult): string {
  if (result.skipped === 0) return ''
  const reasons = result.skip_reasons ?? {}
  const onlyAlreadyFiled =
    Object.keys(reasons).length > 0 && Object.keys(reasons).every((r) => r === 'already_posted')
  if (onlyAlreadyFiled) return `${result.skipped} already filed`
  const foreign = reasons.foreign_account ?? 0
  if (foreign === result.skipped && foreign > 0) {
    return `${foreign} belong to unlinked accounts`
  }
  return `skipped ${result.skipped}`
}

export function useLinkSimpleFINAccount(accountId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      id,
      name,
      connectionId,
    }: {
      id: string
      name: string | null
      /** The connection whose feed offered `id`; it serves the account from now on. */
      connectionId: string
    }) =>
      apiClient.post(`/accounts/${accountId}/link-simplefin`, {
        simplefin_account_id: id,
        simplefin_account_name: name,
        connection_id: connectionId,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.accounts] })
      qc.invalidateQueries({ queryKey: [ROOT.syncHealth] })
    },
  })
}

/**
 * Ask the bank for the full 90 days again, for one account. The recovery
 * after a gap — safe to press any time, because rows already held re-stamp
 * or skip and only what is missing imports.
 */
export function useRefetchSimpleFINAccount(accountId: string | null, budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => {
      // The hook is called before the page knows its account; it is never
      // run until it does (useRefetchAccountWindow's `available`).
      if (!accountId) throw new Error('No account to refetch')
      // No connection named: the server asks the account's own. The page
      // used to name one — the first it had listed.
      return apiClient
        .post<SyncResult>(`/accounts/${accountId}/simplefin-refetch`)
        .then((r) => r.data)
    },
    onSuccess: () => {
      invalidateAfterImport(qc, budgetId)
      void qc.invalidateQueries({ queryKey: [ROOT.simplefinConnections] })
      void qc.invalidateQueries({ queryKey: [ROOT.simplefinRateLimit] })
      void qc.invalidateQueries({ queryKey: [ROOT.simplefinMatches] })
      void qc.invalidateQueries({ queryKey: [ROOT.syncHealth] })
      void qc.invalidateQueries({ queryKey: [ROOT.syncRuns] })
    },
  })
}

export function useUnlinkSimpleFINAccount(accountId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiClient.delete(`/accounts/${accountId}/link-simplefin`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.accounts] })
    },
  })
}

export function useUpdateAccountSimpleFINSettings(accountId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (simplefin_sync_enabled: boolean) =>
      apiClient.patch(`/accounts/${accountId}/simplefin-settings`, null, {
        params: { simplefin_sync_enabled },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.accounts] })
    },
  })
}

/**
 * The bank's accounts, for the link picker. Every fetch is a request to the
 * bridge on the day's all-accounts quota, so it is metered: no refetch on
 * focus, and a failure is not retried (a 429 means the quota is spent and
 * would only be refused again; any other failure still spent a request). The
 * error carries the server's message.
 */
export function useSimpleFINRemoteAccounts(connectionId: string | null) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: [ROOT.simplefinRemoteAccounts, connectionId],
    queryFn: async () => {
      try {
        const { data } = await apiClient.get<{ id: string; name: string }[]>(
          `/simplefin/connections/${connectionId}/accounts`
        )
        return data
      } finally {
        // Counted either way, so the quota bars move with it.
        qc.invalidateQueries({ queryKey: [ROOT.simplefinRateLimit] })
      }
    },
    enabled: !!connectionId,
    staleTime: 60_000,
    ...METERED_QUERY,
  })
}

export function usePendingMatchesForAccount(accountId: string | null) {
  return useQuery({
    queryKey: [ROOT.pendingMatchesAccount, accountId],
    queryFn: async () => {
      const { data } = await apiClient.get<TransactionMatch[]>(
        `/accounts/${accountId}/pending-matches`
      )
      return data
    },
    enabled: !!accountId,
    staleTime: 15_000,
  })
}

export function usePendingMatches(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.simplefinMatches, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<TransactionMatch[]>('/simplefin/matches', {
        params: { budget_id: budgetId },
      })
      return data
    },
    enabled: !!budgetId,
    staleTime: 15_000,
  })
}

/**
 * The open duplicate pairs a register has to draw: one account's when it is
 * one account's register, the whole budget's on All transactions.
 *
 * The all-accounts register used to pass a null account to
 * `usePendingMatchesForAccount`, which disables that query — so it drew no
 * pair at all, on the one page where a typed row and the bank's copy are
 * most likely to be seen side by side.
 */
export function usePendingMatchesForRegister(budgetId: string | null, accountId: string | null) {
  const forAccount = usePendingMatchesForAccount(accountId)
  const forBudget = usePendingMatches(accountId ? null : budgetId)
  return accountId ? forAccount : forBudget
}

export function useAcceptMatch(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    // `keep`: the review's picks for the fields the two rows disagree on —
    // the merge's own argument, since accepting is a merge.
    mutationFn: ({ matchId, keep }: { matchId: string; keep?: MergeKeep }) =>
      apiClient.post(`/simplefin/matches/${matchId}/accept`, { keep: keep ?? null }),
    onSuccess: () => {
      invalidateMatchLists(qc)
      // Accepting merges two rows into one: a transaction change like any
      // other. Its hand-kept copy of that list had missed the reconcile
      // status, whose in_review_count is exactly what a merge settles.
      void invalidateAfterTransactionChange(qc, { budgetId })
    },
  })
}

/** Keep every open pair on an account separate, as one change. Answers with
 *  the batch, so the toast's Undo reopens exactly those pairs. */
export function useRejectAllMatches(accountId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () =>
      apiClient
        .post<{
          rejected: number
          batch_id: string | null
        }>(`/accounts/${accountId}/pending-matches/reject-all`)
        .then((r) => r.data),
    // The same three lists a single "keep separate" refreshes.
    onSuccess: () => void invalidateAfterMatchRejected(qc),
  })
}

export function useRejectMatch() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (matchId: string) => apiClient.post(`/simplefin/matches/${matchId}/reject`),
    onSuccess: () => void invalidateAfterMatchRejected(qc),
  })
}

/** Every list of open pairs: the budget's, and each account's. One spelling
 *  for the three things that change them — a pair accepted, a pair kept
 *  separate, and a pair the server queued or settled while saving a row
 *  (`afterBankMatch` in api/transactions). */
export function invalidateMatchLists(qc: QueryClient) {
  qc.invalidateQueries({ queryKey: [ROOT.simplefinMatches] })
  // Every account's list: the review dialog passes no accountId, and
  // [key, undefined] matches no cached [key, id] — the banner went stale.
  qc.invalidateQueries({ queryKey: [ROOT.pendingMatchesAccount] })
}

/** What a "keep separate" makes stale — one pair or all of them. */
function invalidateAfterMatchRejected(qc: QueryClient) {
  invalidateMatchLists(qc)
  // Rejecting moves no money but closes the pair, and an open pair is
  // what holds a reconciliation back (`in_review_count`).
  qc.invalidateQueries({ queryKey: [ROOT.reconcileStatus] })
}
