import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { downscaleForUpload } from '../utils/imageUpload'
import { today } from '../utils/dates'
import { useAIStatus } from './ai'
import { ROOT } from './queryKeys'
import { invalidateAfterTransactionChange } from './invalidateAfterTransactionChange'
import { invalidateAfterAttachmentChange } from './invalidateAfterAttachmentChange'
import {
  isJobInFlight,
  showJobQueued,
  useInvalidateWhenJobsSettle,
  useInvalidateWhenQueueShrinks,
} from './aiJobSettled'

/** A stable empty list for a watcher with nothing to watch yet. */
const NO_JOBS: readonly AIJob[] = []

/** `unplaced`: a receipt scanned with no account, waiting for one — no
 *  transaction exists yet, so nothing has moved (`receipt_placement`). */
export type AIJobStatus = 'queued' | 'processing' | 'done' | 'error' | 'unplaced'
export type AIJobKind = 'receipt' | 'nl_parse'

export interface AIJobDraft {
  payee: string | null
  amount: string
  date: string
  category: string | null
  /** The category the model named when it resolved to no single category
   *  here (`AIDraft.category_unresolved`). Absent on jobs recorded before it
   *  existed. */
  category_unresolved?: string | null
  /** The last four digits of the card that paid, when the receipt printed
   *  them. Absent on jobs recorded before it existed. */
  card_last4?: string | null
  memo: string | null
  confidence: number
  /** The fields the read failed a plausibility check on — a date outside
   *  the window, a total its payment line or items disagree with
   *  (`backend/.../domain/receipt_checks.py`). Any check has already capped
   *  `confidence`. Absent on jobs recorded before it existed. */
  checks?: AIJobDraftCheck[]
  /** The date the receipt read as, when it was out of window and `date` is
   *  today instead. */
  date_read?: string | null
  /** The payment line's amount, when it disagrees with the total. */
  tender_amount?: string | null
  /** What the line items add up to, when that disagrees with the total. */
  line_items_total?: string | null
  /** The category the model picked, when `category` is another one instead:
   *  a category named after the store, overruled by most of the line items
   *  (`items`) or by what this payee is usually filed to (`history`). */
  category_model?: string | null
  category_from?: 'items' | 'history' | null
}

/** `items`: the read was cut short or looped in its line items, or gave one
 *  line for everything, so only the fields before them count and no split
 *  is offered. `views_differ`: the receipt's photos read different totals
 *  (`result.crosscheck` says which was chosen). */
export type AIJobDraftCheck = 'date' | 'amount' | 'items' | 'views_differ'

export interface AIJobSplitLine {
  category: string
  amount: string
}

export interface AIJobRequest {
  prompt: string
  system?: string
  model?: string
  think?: boolean | null
  format?: string | null
}

/** The scan was submitted against one account and the card that paid is on
 *  file for another, so the worker placed it there (`ai_worker._place`). */
export interface AIJobAccountSwitch {
  from_account_id: string
  to_account_id: string
  card_last4: string
}

export interface AIJobResult {
  extraction?: Record<string, unknown>
  draft?: AIJobDraft
  /** The model's split as checked at read time. Filed as the row's split when
   *  the scan lands, where its category could be; otherwise a suggestion. */
  suggested_split?: AIJobSplitLine[] | null
  /** Set when the card that paid decided where the scan landed. */
  placed_by?: 'card_ending'
  account_switched?: AIJobAccountSwitch
  /** A row in the same account this receipt looks already entered as — the
   *  same amount within a few days, scanned in or carrying a receipt
   *  (`receipt_placement.entered_already`). As of the scan. */
  already_entered?: { transaction_id: string; account_id: string; date: string }
  request?: AIJobRequest
  /** Exactly what the model returned, pre-parse — present on success AND on
   * failure, so a structured-output problem is distinguishable from
   * everything else. */
  raw_response?: string | null
  /** Thinking transcript, when the model produced one. */
  thinking?: string
  done_reason?: string
  /** Why a failed (or retrying) job failed, in layers — written by
   *  `backend/.../ai/failure_text.py`. Absent on jobs recorded before it;
   *  read through `jobFailure`, which falls back to `error`. */
  failure?: AIJobFailure
  /** How the read was made — the facts behind "what differed from the
   *  default" (`readNotes`). Absent on jobs recorded before it. */
  read?: AIJobRead
  /** How the photos of one receipt compared, when two or more were read
   *  (`backend/.../domain/receipt_crosscheck.py`). */
  crosscheck?: AIJobCrosscheck
}

/** Each photo of a receipt is read on its own, then the reads are compared
 *  field by field. Values are as the draft carries them: a total is signed. */
export interface AIJobCrosscheck {
  /** How many photos were read. */
  views: number
  /** Fields two or more photos read the same. */
  agreed: string[]
  /** Fields the photos read differently, with each photo's value in order. */
  differed: Record<string, (string | null)[]>
  /** The value kept for each field in `differed`. */
  chosen: Record<string, string | null>
  /** The total and the date both read the same on two or more photos. */
  confirmed: boolean
}

export interface AIJobRead {
  /** Which attempt produced this result; earlier ones failed. */
  attempt: number
  max_attempts: number
  /** System → AI → Advanced → Thinking, when the read was made. */
  thinking_setting?: 'auto' | 'on' | 'off'
  /** Whether the call that produced the read thought; null when the model
   *  doesn't think at all. */
  thinking?: boolean | null
  /** Thinking ran out of room or looped, so the receipt was read again without it. */
  thinking_fallback?: boolean
  /** Degrees clockwise the photo was turned before it was read, because it
   *  was taken sideways or upside down. Absent or 0: read as it came. */
  turned?: number
  /** How many photos of the receipt there were. Absent on older jobs: one. */
  views?: number
  /** Photos that could not be read (not a receipt, or no usable reply) and
   *  were left out of the comparison. */
  views_skipped?: number
}

export interface AIJobFailure {
  /** What happened, one short sentence: always shown. */
  headline: string
  /** What to do about it. */
  next_step: string
  /** The evidence — why the call stopped, model, thinking, tokens, time. */
  technical: string | null
  /** The setting that helps, as the screen labels it ("System → AI → …"). */
  settings: string | null
}

export interface ReceiptBankMatch {
  id: string
  account_id: string
  date: string
  amount: string
}

export interface AIJob {
  id: string
  budget_id: string
  kind: AIJobKind
  status: AIJobStatus
  payload: {
    account_id?: string
    original_filename?: string
    content_type?: string
    text?: string
    client_today?: string
  }
  result: AIJobResult | null
  error: string | null
  model: string | null
  attempts: number
  max_attempts: number
  transaction_id: string | null
  /** The linked transaction was deleted after this job ran. Served on every
   *  path, derived from the same subquery as `transaction_account_id`. */
  transaction_removed: boolean
  /** Is the transaction this job created still waiting for approval?
   *  Served — the rule is `AI_NEEDS_REVIEW` in
   *  `backend/.../repositories/txn_filters.py`, the same expression the nav
   *  badge's count sums, so the badge and this page describe one population.
   *  The client cannot compute it: it has a transaction id and nothing else
   *  about that row. */
  needs_review: boolean
  /** The account the created transaction is in NOW — served, because the
   *  client holds a transaction id and nothing else about the row, and
   *  because `payload.account_id` is only where the scan was submitted.
   *  Null when there is no transaction (still queued, or deleted since). */
  transaction_account_id: string | null
  /** The category the created transaction is filed in NOW — served
   *  (`AIJob.transaction_category_id` in backend/.../db/models.py), for the
   *  same reason as the account. `result.draft.category` is the model's pick,
   *  a label, and stays exactly as the model gave it. Null when the row is
   *  uncategorized, a split, or does not exist. */
  transaction_category_id: string | null
  /** The created transaction's date NOW — served (`AIJob.transaction_date`),
   *  so the category picker shows the right month's envelope balances. Null
   *  when there is no transaction. */
  transaction_date: string | null
  /** The created transaction is a split parent: its category is its lines',
   *  and the server refuses one on the parent. False with no transaction. */
  transaction_is_split: boolean
  /** The account that owns `result.draft.card_last4`, as of now — served
   *  (`AIJob.card_ending_account_id`), because which account an ending is on
   *  is the server's question: the worker asks it to place a scan. */
  card_ending_account_id: string | null
  /** For a receipt waiting for an account: the one existing row it matches
   *  (`receipt_placement.bank_match`), asked at read time. */
  bank_match?: ReceiptBankMatch | null
  /** The receipt's photos on its row, in order — every one a view of the
   *  same receipt. Served (`AIJob.attachment_ids`); empty until a scan is
   *  placed, and for a description. */
  attachment_ids: string[]
  /** How many more photos this scan takes — served (`ai_worker.views_left`,
   *  the rule `/views` accepts by), so it counts photos still staged on a
   *  scan waiting for an account. 0 when it takes none. */
  views_left: number
  created_at: string
  started_at: string | null
  finished_at: string | null
}

export interface AIJobListResponse {
  jobs: AIJob[]
  total_count: number
}

export function useAIJobs(
  budgetId: string | null,
  opts: {
    status?: AIJobStatus
    kind?: AIJobKind
    /** true = the work waiting on the user; false = everything else. The
     *  page's two sections are this filter and its negation, so every job
     *  appears in exactly one of them. */
    needsReview?: boolean
    limit?: number
    offset?: number
  } = {}
) {
  const query = useQuery({
    queryKey: [ROOT.aiJobs, budgetId, opts],
    queryFn: async () => {
      const params = new URLSearchParams()
      if (opts.status) params.set('status_filter', opts.status)
      if (opts.kind) params.set('kind', opts.kind)
      if (opts.needsReview !== undefined) params.set('needs_review', String(opts.needsReview))
      if (opts.limit) params.set('limit', String(opts.limit))
      if (opts.offset) params.set('offset', String(opts.offset))
      const { data } = await apiClient.get<AIJobListResponse>(
        `/${budgetId}/ai/jobs?${params.toString()}`
      )
      return data
    },
    enabled: !!budgetId,
    // Poll while THIS list shows in-flight work. Deriving from the list's own
    // data (not the separate counts query, as before) matters: the counts
    // query flips active→0 the instant a job finishes, and react-query
    // CANCELS a pending tick when the interval turns off — the list froze on
    // the pre-completion snapshot forever. Self-derived, the interval turns
    // off only after the fetch that rendered the terminal state.
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => isJobInFlight(j.status)) ? 4_000 : false,
    // Catch up when the PWA is foregrounded — "walk away, come back" is the
    // designed receipt flow (the app-wide default is false).
    refetchOnWindowFocus: true,
  })
  useInvalidateWhenJobsSettle(query.data?.jobs ?? NO_JOBS)
  return query
}

/** The AI job that created a given transaction — powers the review modal
 * when an AI transaction is opened from the register. */
export function useAIJobForTransaction(budgetId: string | null, transactionId: string | null) {
  const query = useQuery({
    queryKey: [ROOT.aiJobForTxn, budgetId, transactionId],
    queryFn: async () => {
      const { data } = await apiClient.get<AIJobListResponse>(`/${budgetId}/ai/jobs`, {
        params: { transaction_id: transactionId, limit: 1 },
      })
      return data.jobs[0] ?? null
    },
    enabled: !!budgetId && !!transactionId,
    staleTime: 30_000,
    // "Try again" in the editor requeues this job: follow it until it settles,
    // so the banner and the row it refreshed both catch up.
    refetchInterval: (query) => {
      const s = query.state.data?.status
      return s && isJobInFlight(s) ? 2_000 : false
    },
  })
  useWatchedJob(query.data)
  return query
}

/** One job some query is showing, watched for the moment it settles. */
function useWatchedJob(job: AIJob | null | undefined): void {
  const jobs = useMemo(() => (job ? [job] : NO_JOBS), [job])
  useInvalidateWhenJobsSettle(jobs)
}

export interface AIJobCounts {
  /** Jobs queued or processing right now. */
  active: number
  /** AI-created transactions still waiting to be reviewed. */
  needsReview: number
}

/**
 * The header badge's two numbers. `active` alone drops to zero at exactly the
 * moment the work finishes — i.e. when there is finally something for the user
 * to look at — so the badge has to know about both.
 */
export function useAIJobCounts(budgetId: string | null) {
  const aiStatus = useAIStatus()
  const query = useQuery({
    queryKey: [ROOT.aiJobsActive, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<{ count: number; needs_review?: number }>(
        `/${budgetId}/ai/jobs/active-count`
      )
      return { active: data.count, needsReview: data.needs_review ?? 0 } satisfies AIJobCounts
    },
    // Gated on `enabled`, not `available`: how many transactions are waiting
    // for review is a fact about the user's own data. Hiding it because Ollama
    // happens not to answer a ping right now would drop the notification
    // precisely when nothing new can arrive to replace it.
    enabled: !!budgetId && aiStatus.data?.enabled === true,
    refetchInterval: (query) => ((query.state.data?.active ?? 0) > 0 ? 4_000 : 30_000),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })
  useInvalidateWhenQueueShrinks(budgetId, query.data?.active)
  return query
}

export function useSubmitReceipt(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    // `accountId: null` scans with no account: the receipt waits, unplaced,
    // until the card on it or a person says where it goes.
    // Every file is a photo of ONE receipt: the server reads each and
    // compares them, and makes one transaction. Up to `receipt_max_views`
    // (useAIStatus).
    mutationFn: async ({ files, accountId }: { files: File[]; accountId: string | null }) => {
      const formData = new FormData()
      // API-layer downscale: covers ReceiptScanTab too, which used to send
      // the raw camera file. Re-running on an already-downscaled file is a
      // no-op (size gate in shouldDownscale).
      for (const file of files) formData.append('files', await downscaleForUpload(file))
      if (accountId) formData.append('account_id', accountId)
      formData.append('client_today', today())
      const { data } = await apiClient.post<AIJob>(`/${budgetId}/ai/receipts`, formData)
      return data
    },
    onSuccess: (job) => {
      showJobQueued(qc, budgetId, job)
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}

/** Queue a typed or dictated description, like a receipt: nobody waits on
 *  the model. `accountId: null` has it wait, unplaced, in AI Activity until a
 *  person chooses one. */
export function useSubmitDescription(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ text, accountId }: { text: string; accountId: string | null }) =>
      apiClient
        .post<AIJob>(`/${budgetId}/ai/descriptions`, {
          text,
          account_id: accountId,
          client_today: today(),
        })
        .then((r) => r.data),
    onSuccess: (job) => {
      showJobQueued(qc, budgetId, job)
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}

/** Give a waiting receipt its account, or the existing row it belongs on.
 *  It creates or edits a transaction, so everything a transaction change
 *  stales goes stale here too. */
export function usePlaceReceipt(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ jobId, ...target }: { jobId: string } & PlaceTarget) =>
      apiClient.post<AIJob>(`/${budgetId}/ai/jobs/${jobId}/place`, target).then((r) => r.data),
    onSuccess: (job) => {
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
      void invalidateAfterTransactionChange(qc, {
        budgetId,
        accountId: job.transaction_account_id,
        transactionIds: job.transaction_id ? [job.transaction_id] : [],
      })
      void invalidateAfterAttachmentChange(qc, job.transaction_id ? [job.transaction_id] : [])
    },
  })
}

export type PlaceTarget = { account_id: string } | { transaction_id: string }

export function useRetryAIJob(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) =>
      apiClient.post<AIJob>(`/${budgetId}/ai/jobs/${jobId}/retry`).then((r) => r.data),
    onSuccess: (job) => {
      showJobQueued(qc, budgetId, job)
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}

export function useReprocessAIJob(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) =>
      apiClient.post<AIJob>(`/${budgetId}/ai/jobs/${jobId}/reprocess`).then((r) => r.data),
    onSuccess: (job) => {
      showJobQueued(qc, budgetId, job)
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}

/** Add photos of the same receipt to a finished scan and read it again from
 *  all of them, up to `AIJob.views_left`. They are staged like the photos
 *  taken at submit and go on the row once read. */
export function useAddReceiptViews(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ jobId, files }: { jobId: string; files: File[] }) => {
      const formData = new FormData()
      for (const file of files) formData.append('files', await downscaleForUpload(file))
      const { data } = await apiClient.post<AIJob>(`/${budgetId}/ai/jobs/${jobId}/views`, formData)
      return data
    },
    // The row's receipt caches refresh when the job settles
    // (`invalidateAfterJobSettled`), which is when the photos reach it.
    onSuccess: (job) => {
      showJobQueued(qc, budgetId, job)
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}

export function useDeleteAIJob(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (jobId: string) => apiClient.delete(`/${budgetId}/ai/jobs/${jobId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.aiJobs] })
      qc.invalidateQueries({ queryKey: [ROOT.aiJobsActive] })
    },
  })
}
