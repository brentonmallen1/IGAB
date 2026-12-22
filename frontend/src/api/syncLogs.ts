/**
 * The bank-sync log, and the health check that badges the nav.
 *
 * Exists because nothing recorded a sync before: `last_sync_at` plus an error
 * field that a successful run cleared meant a sync importing none of an
 * account's transactions left the same trace as one that worked.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient } from './client'
import { invalidateAfterImport } from './invalidateAfterImport'
import { ROOT } from './queryKeys'
import type { BalanceDrift, BankError, OrphanedLink } from './simplefin'

export interface SyncRunAccount {
  account_id: string | null
  account_name: string | null
  simplefin_account_id: string | null
  /** Zero, on an account the run was told to sync, means the link is broken. */
  feed_txn_count: number
  feed_oldest_date: string | null
  /** The field worth the whole table: how recent the bank's newest row is. */
  feed_newest_date: string | null
  imported: number
  adopted: number
  /** This run re-stamped existing rows with ids the bank re-issued. */
  reidentified: boolean
  orphaned: boolean
  /** The bank's balance as the run received it, and the ledger's cleared
   *  total once the run's rows were in. Canonical decimal strings. */
  bank_balance: string | null
  ledger_cleared_balance: string | null
  /** Whether those two agreed. Null when either was unknown, which is not
   *  the same as disagreeing. Recorded for EVERY account a run touched,
   *  unlike `balance_drift`, which is deliberately only about reconciled
   *  ones — a tracking account had nowhere to be checked before. */
  balance_agrees: boolean | null
}

/** A linked row a run found missing from the feed. `removed` is a pending
 *  hold the sync wrote; `kept` a row the person entered or the bank posted;
 *  `reported_again` a kept posted row whose id came back. */
export interface NoLongerReported {
  transaction_id: string
  account_id: string
  date: string
  payee: string | null
  amount: string
  sync_id: string | null
  kind: 'pending_hold' | 'linked_to_hold' | 'posted'
  action: 'removed' | 'kept' | 'reported_again'
}

export interface SyncRun {
  id: string
  connection_id: string | null
  trigger: string
  /** ok | error | rate_limited | degraded */
  status: string
  window_start: string | null
  window_end: string | null
  duration_ms: number | null
  error: string | null
  bank_errors: BankError[]
  orphaned_links: OrphanedLink[]
  /** Reconciled accounts the run left off from the bank. */
  balance_drift: BalanceDrift[]
  /** Opening balances this run declined to write, one sentence each: a
   *  first sync that would have left a liability holding money. */
  refused_anchors: string[]
  /** First syncs that wrote no opening balance because the account already
   *  had history, one sentence each. Informational, never a fault. */
  anchors_skipped_for_history?: string[]
  feed_txn_count: number
  imported: number
  skipped: number
  skip_reasons: Record<string, number>
  matched: number
  adopted: number
  cleared: number
  review_queued: number
  removed_pending: number
  anchored: number
  /** Each linked row the run found missing from the feed, and what it did
   *  (server: `domain/bank_absence.Absence`). */
  no_longer_reported?: NoLongerReported[]
  /** Present when the run's writes can be taken back as a unit. */
  change_batch_id: string | null
  undone_at: string | null
  created_at: string
  /** What this run found that needs a person, by kind — served
   *  (`domain/sync_attention.py`), the rule the nav dot's health check uses
   *  too. Empty is healthy. */
  attention: AttentionKind[]
}

/** A kind of finding that needs a person: each names the `SyncHealth` list
 *  that carries it. The bridge's other notes (the 90-day range cap) are
 *  never one. */
export type AttentionKind =
  'failed' | 'needs_auth' | 'orphaned_links' | 'unserved' | 'balance_drift' | 'refused_anchors'

/** A connection whose latest run could not proceed at all. It stands until
 *  that connection's next run that was not throttled. */
export interface FailedSync {
  connection_id: string
  error: string | null
  run_id: string
}

export interface SyncRunDetail extends SyncRun {
  accounts: SyncRunAccount[]
}

/** An account the latest run was told to sync and the feed offered nothing
 *  for — no rows, no balance. Whatever the cause, it has stopped. */
export interface UnservedAccount {
  account_id: string
  account_name: string | null
  /** The run that found it (served by the health check). */
  run_id?: string | null
}

/** A refused opening balance, as the health check serves it (server:
 *  `RefusedAnchorInfo`). A run recorded before refusals named their account
 *  serves no account; it stands for its connection. */
export interface RefusedAnchor {
  account_id: string | null
  account_name: string | null
  connection_id: string | null
  /** The run's sentence, which names the account and what to do. */
  text: string
  run_id: string
}

export interface SyncHealth {
  failed: FailedSync[]
  orphaned_links: OrphanedLink[]
  needs_auth: BankError[]
  balance_drift: BalanceDrift[]
  refused_anchors: RefusedAnchor[]
  unserved: UnservedAccount[]
  /** Which of the lists above are non-empty — what lights the dot. */
  attention: AttentionKind[]
  last_run_at: string | null
}

export function useSyncRuns(budgetId: string | null, opts: { limit?: number } = {}) {
  return useQuery({
    queryKey: [ROOT.syncRuns, budgetId, opts],
    queryFn: async () => {
      const { data } = await apiClient.get<{ runs: SyncRun[]; total_count: number }>(
        `/${budgetId}/simplefin/sync-runs`,
        { params: { limit: opts.limit ?? 50 } }
      )
      return data
    },
    enabled: !!budgetId,
  })
}

/** Fetched only when a row is expanded — the list stays cheap. */
export function useSyncRun(budgetId: string | null, runId: string | null) {
  return useQuery({
    queryKey: [ROOT.syncRun, budgetId, runId],
    queryFn: async () => {
      const { data } = await apiClient.get<SyncRunDetail>(
        `/${budgetId}/simplefin/sync-runs/${runId}`
      )
      return data
    },
    enabled: !!budgetId && !!runId,
  })
}

/**
 * What badges the nav. A fault clears as soon as a later sync looks at the
 * same account (or the same bank) and finds it clean — a badge that outlives
 * its cause is one people learn to ignore.
 */
export function useSyncHealth(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.syncHealth, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<SyncHealth>(`/${budgetId}/simplefin/sync-runs/health`)
      return data
    },
    enabled: !!budgetId,
  })
}

/** Whether the dot lights: the server's `attention`, the same rule each
 *  run's verdict reads. It was a second rule here, which ignored a refused
 *  opening balance the run log already called broken. */
export function hasSyncFault(health: SyncHealth | undefined): boolean {
  return (health?.attention.length ?? 0) > 0
}

/**
 * Take back everything one run wrote. Rows the person has edited since are
 * left alone; the result says how many.
 */
export function useUndoSyncRun(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (runId: string) => {
      const { data } = await apiClient.post<{ undone: number; skipped: number }>(
        `/${budgetId}/simplefin/sync-runs/${runId}/undo`
      )
      return data
    },
    onSuccess: () => {
      invalidateAfterImport(qc, budgetId)
      qc.invalidateQueries({ queryKey: [ROOT.syncRuns] })
      qc.invalidateQueries({ queryKey: [ROOT.syncRun] })
      qc.invalidateQueries({ queryKey: [ROOT.syncHealth] })
    },
  })
}
