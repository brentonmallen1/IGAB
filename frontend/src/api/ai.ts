import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { METERED_QUERY } from './meteredQuery'
import { ROOT } from './queryKeys'

export interface AIStatus {
  enabled: boolean
  available: boolean
  host: string | null
  model: string | null
  /** Raw ollama_vision_model setting (null when no override is set). */
  vision_model: string | null
  /** The model receipt scans will actually use — the vision override when
   * set, otherwise the main model. Resolved server-side so the UI never
   * re-implements the fallback chain. */
  receipt_model: string
  /** Whether that model supports vision, from the same /api/show probe the
   * worker gates receipt scans on. null = unknown (Ollama unreachable, or
   * too old to report capabilities) — never render that as "unsupported". */
  receipt_model_vision: boolean | null
  /** What that model advertises it can take, and what a scan will ask for. */
  receipt_model_context_length: number | null
  receipt_num_ctx: number | null
  /** The assistant's model through its own fallback chain (override → main). */
  chat_model: string
  /** Whether it can call tools, from the same probe the chat route gates on.
   * null = unknown — never render that as "unsupported". */
  chat_model_tools: boolean | null
  /** What the model advertises it can take, and what the app will ask for. */
  chat_model_context_length: number | null
  chat_num_ctx: number | null
  /** How much the assistant may change: none | confirm | unasked. Worked out
   *  on the server from the action settings; see standingNote.ts. */
  chat_trust: string
  /** How many photos one receipt is read from (`MAX_VIEWS` in
   *  backend/.../domain/receipt_crosscheck.py); the server refuses more. */
  receipt_max_views: number
}

/**
 * Ollama names models "name:tag" with ":latest" implied when untagged — an
 * env-seeded "gemma4" and the tile's "gemma4:latest" are the same model.
 * Without this the selected tile silently loses its highlight.
 */
export function sameOllamaModel(
  a: string | null | undefined,
  b: string | null | undefined
): boolean {
  if (!a || !b) return false
  const norm = (m: string) => (m.endsWith(':latest') ? m.slice(0, -':latest'.length) : m)
  return norm(a) === norm(b)
}

export function useAIStatus() {
  return useQuery({
    queryKey: [ROOT.aiStatus],
    queryFn: async () => {
      const { data } = await apiClient.get<AIStatus>('/ai/status')
      return data
    },
    staleTime: 300_000, // cache for 5 minutes
    retry: false,
  })
}

/** Force a fresh AI status check (bypasses cache). */
export function useTestAIConnection() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.get<AIStatus>('/ai/status')
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.aiStatus] })
    },
  })
}

/** How one way of loading pages did on a known page (`POST /ai/web/check`). */
export interface WebLoaderCheck {
  ok: boolean
  via: string
  seconds: number | null
  title: string | null
  message: string | null
}

/** Load a known public page through the browser or FlareSolverr alone, with
 *  the saved address. Admin only. */
export function useCheckWebLoader() {
  return useMutation({
    mutationFn: async (via: 'browser' | 'flaresolverr') => {
      const { data } = await apiClient.post<WebLoaderCheck>(`/ai/web/check/${via}`)
      return data
    },
  })
}

export interface OllamaModel {
  name: string
  size: number
  capabilities: string[]
  /** The model's maximum context in tokens, when the server reports it. */
  context_length: number | null
}

export function useOllamaModels() {
  return useQuery({
    queryKey: [ROOT.ollamaModels],
    queryFn: async () => {
      const { data } = await apiClient.get<{ models: OllamaModel[] }>('/ai/models')
      return data.models
    },
    staleTime: 60_000, // cache for 1 minute
    retry: false,
  })
}

export interface SuggestCategoryResult {
  category_id: string | null
  category_name: string | null
  confidence: number
}

export function useSuggestCategory(budgetId: string) {
  return useMutation({
    mutationFn: (body: { payee_name: string; amount: number; memo?: string }) =>
      apiClient
        .post<SuggestCategoryResult>(`/${budgetId}/ai/suggest-category`, body)
        .then((r) => r.data),
  })
}

/** Candidate match patterns for a set of raw names, best first as the server
 *  ranked them. Empty when nothing proposed matched even one name. */
export function useSuggestRegex(budgetId: string) {
  return useMutation({
    mutationFn: (names: string[]) =>
      apiClient
        .post<{ patterns: string[] }>(`/${budgetId}/ai/suggest-regex`, { names })
        .then((r) => r.data.patterns),
  })
}

/** A month's spending summarised by the model: every fetch is a generation. */
export function useSpendingInsights(budgetId: string | null, month?: string) {
  return useQuery({
    queryKey: [ROOT.aiInsights, budgetId, month],
    queryFn: async () => {
      const { data } = await apiClient.get<{ insights: string }>(`/${budgetId}/ai/insights`, {
        params: month ? { month } : undefined,
      })
      return data.insights
    },
    enabled: !!budgetId,
    staleTime: 300_000,
    ...METERED_QUERY,
  })
}
