import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { apiClient } from './client'
import { invalidateAfterMoneyMove } from './invalidateAfterMoneyMove'
import { ROOT } from './queryKeys'
import { today } from '../utils/dates'
import { parseApiDecimal } from '../utils/money'

export interface Conversation {
  id: string
  title: string | null
  created_at: string
  updated_at: string
  message_count: number
  /** Who started it, named by the server. Null once that account is gone. */
  user_id: string | null
  user_name: string | null
  /** The model this chat picked for itself; null follows the default. */
  model: string | null
  /** How full the chat is, 0–1, as the server measured it, and its verdict
   *  on whether that is nearly full. Null until an answer has been measured.
   *  See chatFill.ts. */
  fill: number | null
  nearly_full: boolean
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'tool'
  content: string
  thinking: string | null
  /** How long the model reasoned. Null when it did not, or for old messages. */
  thinking_ms: number | null
  /** One entry per tool the model called, with raw and resolved arguments. */
  tool_calls: ToolTraceEntry[] | null
  /** The grounding verdict, as it stood when the answer was written. */
  grounding: {
    figures: number
    grounded: number
    derived: number
    unsupported: string[]
    lookups: number
  } | null
  created_at: string
  ai_call_id: string | null
  /** Who asked, on a question; null on an answer. See chatPeople.ts. */
  user_id: string | null
  user_name: string | null
  /** Changes this answer proposed, each with what became of it. */
  actions: ChatAction[]
  /** What this answer kept in memory, and still does. */
  memories: ChatMemory[]
}

/**
 * Something the household told the assistant that it keeps between
 * conversations. Facts only; memoryWording.ts words them.
 */
export const MEMORY_KINDS = ['item', 'fact'] as const
export type MemoryKind = (typeof MEMORY_KINDS)[number]
/** What became of something considered. The server's list (`ai/memory.py`);
 *  `shared/ai_memory_vocab.json` holds both suites to it. */
export const MEMORY_DECISIONS = ['considering', 'waiting', 'bought', 'dropped'] as const
export type MemoryDecision = (typeof MEMORY_DECISIONS)[number]

export interface ChatMemory {
  id: string
  /** item (something considered, and what was decided) | fact. */
  kind: MemoryKind | (string & {})
  text: string
  /** For an item: the price they said, if they did. */
  amount: number | null
  /** For an item: one of `MEMORY_DECISIONS`, or something newer. */
  decision: MemoryDecision | (string & {}) | null
  note: string | null
  /** For an item: the link they gave for it. The server keeps only http and
   *  https addresses. */
  url?: string | null
  /** Who it came from; the memory is the household's. */
  user_id: string | null
  user_name: string | null
  created_at: string | null
  updated_at: string | null
}

export interface MemoryList {
  /** Whether the assistant is keeping anything at all right now. */
  enabled: boolean
  /** The most a budget keeps. */
  limit: number
  memories: ChatMemory[]
}

/** A memory off the wire: its price becomes a number, in one place. */
export function parseMemory(raw: unknown): ChatMemory {
  const m = raw as ChatMemory & { amount: number | string | null }
  return {
    ...m,
    amount: m.amount === null || m.amount === undefined ? null : parseApiDecimal(m.amount),
  }
}

export function useMemories(budgetId: string | null, search = '') {
  return useQuery({
    queryKey: [ROOT.aiMemories, budgetId, search],
    queryFn: async () => {
      const { data } = await apiClient.get<MemoryList>(`/${budgetId}/ai/memories`, {
        params: search ? { search } : undefined,
      })
      return { ...data, memories: data.memories.map(parseMemory) }
    },
    enabled: !!budgetId,
  })
}

function refreshMemory(qc: QueryClient, budgetId: string) {
  qc.invalidateQueries({ queryKey: [ROOT.aiMemories, budgetId] })
  // The answer that kept it shows it kept.
  qc.invalidateQueries({ queryKey: [ROOT.aiConversation, budgetId] })
}

/** Make the assistant forget one thing. */
export function useForgetMemory(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (memoryId: string) => apiClient.delete(`/${budgetId}/ai/memories/${memoryId}`),
    // On a failure too: the likeliest one is that someone else already
    // forgot it, and then the list on screen is what is out of date.
    onSettled: () => refreshMemory(qc, budgetId),
  })
}

/**
 * Make the assistant forget everything it keeps for this budget.
 *
 * A hook of its own, taking nothing. It used to be `useForgetMemory(null)`,
 * which put "delete everything" one missing id away from "delete this".
 */
export function useForgetAllMemories(budgetId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiClient.delete(`/${budgetId}/ai/memories`),
    onSettled: () => refreshMemory(qc, budgetId),
  })
}

/**
 * The kinds of change the assistant may propose. The server's list
 * (`ai/actions.py`, `KINDS`); `shared/ai_action_kinds.json` holds both suites
 * to it, and everything that words a kind is a `Record` over this type, so a
 * kind added here cannot ship without its label and its card wording.
 */
export const ACTION_KIND_IDS = [
  'move_money',
  'set_assigned',
  'cover_overspending',
  'add_wish',
] as const
export type ActionKindId = (typeof ACTION_KIND_IDS)[number]

/**
 * A change the assistant proposed. Facts only: the card words them
 * (actionWording.ts), and whether it needed a confirmation was the server's call
 * (`ai/actions.py`).
 */
export interface ChatAction {
  id: string
  /** One of `ACTION_KIND_IDS`, or something a newer server added. */
  kind: ActionKindId | (string & {})
  /** pending | applied | cancelled | failed. */
  status: string
  /** Applied without asking, because the kind's setting allowed it. */
  auto: boolean
  amount: number
  /** First of the month, YYYY-MM-DD. */
  month: string
  from_name: string | null
  to_name: string | null
  /** For a new assigned amount: what it was. */
  previous: number | null
  /** For a new wish: its cool-off in days (null = the household's usual)
   *  and the reason given for waiting. Absent on other kinds. */
  cooling_days?: number | null
  note?: string | null
  /** For a new wish: its vendor, and its tags in the household's spelling.
   *  Null and [] on a proposal made before the chat could name them. */
  vendor?: string | null
  tags?: string[]
  /** A wish proposed from the chat: the page it was about, and the
   *  description written from the conversation for its notes. */
  url?: string | null
  description?: string | null
  /** A new wish, once applied: the wish it became, for the card's link. It
   *  may since have been bought, dropped or undone. */
  wish_id?: string | null
  error: string | null
  /** The change-log batch to undo, once applied. */
  batch_id: string | null
}

export interface ToolTraceEntry {
  name: string
  arguments: Record<string, unknown>
  resolved_arguments: Record<string, unknown> | null
  delegates_to: string | null
  row_count: number | null
  truncated: boolean
  duration_ms: number | null
  error: string | null
}

export interface ConversationDetail extends Omit<Conversation, 'message_count'> {
  /** The last message the running summary covers; everything up to it
   *  reaches the model as a summary. All the messages are still listed. */
  summarised_through_message_id: string | null
  /** That summary: what the model is given in place of the older messages. */
  summary: string | null
  messages: ChatMessage[]
}

export function useConversations(budgetId: string | null) {
  return useQuery({
    queryKey: [ROOT.aiConversations, budgetId],
    queryFn: async () => {
      const { data } = await apiClient.get<Conversation[]>(`/${budgetId}/ai/conversations`)
      return data
    },
    enabled: !!budgetId,
  })
}

export function useConversation(budgetId: string | null, conversationId: string | null) {
  return useQuery({
    queryKey: [ROOT.aiConversation, budgetId, conversationId],
    queryFn: async () => {
      const { data } = await apiClient.get<ConversationDetail>(
        `/${budgetId}/ai/conversations/${conversationId}`
      )
      return data
    },
    enabled: !!budgetId && !!conversationId,
  })
}

/**
 * Confirm or cancel a proposed change. Confirming is a change to the budget
 * like any other, so everything a money move stales is staled.
 *
 * `onApplied` runs here, on the mutation, not from the card that pressed the
 * button: the card can unmount while the request is out — the answer it sat
 * in lands and the transcript redraws it — and the Undo it offers must not
 * be lost with it.
 */
export function useDecideAction(budgetId: string, onApplied?: (applied: ChatAction) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirm' | 'cancel' }) =>
      apiClient
        // The person's own date: a wish confirmed today starts cooling off
        // today, and the server's clock is already tomorrow every evening
        // west of UTC.
        .post<ChatAction>(`/${budgetId}/ai/actions/${id}/${verdict}`, { client_today: today() })
        .then((r) => parseAction(r.data)),
    onSuccess: (decided) => {
      qc.invalidateQueries({ queryKey: [ROOT.aiConversation, budgetId] })
      if (decided.status === 'applied') {
        invalidateAfterAction(qc, budgetId)
        onApplied?.(decided)
      }
    },
    // Someone else decided it first, or the budget refused: either way what
    // the card shows is out of date.
    onError: () => void qc.invalidateQueries({ queryKey: [ROOT.aiConversation, budgetId] }),
  })
}

/**
 * Everything on screen that a change made from the chat can have altered.
 *
 * One list, for both ways such a change lands: a Confirm, and an answer
 * during which a setting let one apply at once. They each had their own, and
 * neither knew about the wishlist — a wish added from the chat was missing
 * from the wishlist page until its cache happened to expire.
 */
export function invalidateAfterAction(qc: QueryClient, budgetId: string): void {
  qc.invalidateQueries({ queryKey: [ROOT.changes, budgetId] })
  qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
  void invalidateAfterMoneyMove(qc, budgetId)
}

/**
 * A proposal off the wire. Amounts arrive as numbers in a conversation and as
 * decimal strings on the stream; both become numbers here, in one place.
 */
export function parseAction(raw: unknown): ChatAction {
  const a = raw as ChatAction & { amount: number | string; previous: number | string | null }
  return {
    ...a,
    amount: parseApiDecimal(a.amount),
    previous: a.previous === null || a.previous === undefined ? null : parseApiDecimal(a.previous),
  }
}

export function useDeleteConversation(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (conversationId: string) =>
      apiClient.delete(`/${budgetId}/ai/conversations/${conversationId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.aiConversations] })
    },
  })
}

export interface AICall {
  id: string
  feature: string
  feature_label: string
  model: string
  endpoint: string
  status: 'ok' | 'error' | 'cancelled'
  error: string | null
  round: number
  duration_ms: number | null
  prompt_tokens: number | null
  completion_tokens: number | null
  tool_call_count: number
  created_at: string
}

export interface AICallDetail extends AICall {
  system: string | null
  messages: { role: string; content: string }[]
  response: string | null
  thinking: string | null
  tools: unknown[]
  tool_trace: ToolTraceEntry[]
  /** The prompt aged out of retention — not "never recorded". */
  payload_pruned: boolean
}

export function useAICalls(budgetId: string | null, opts: { limit?: number } = {}) {
  return useQuery({
    queryKey: [ROOT.aiCalls, budgetId, opts],
    queryFn: async () => {
      const { data } = await apiClient.get<{ calls: AICall[]; total_count: number }>(
        `/${budgetId}/ai/calls`,
        { params: { limit: opts.limit ?? 50 } }
      )
      return data
    },
    enabled: !!budgetId,
  })
}

export function useAICall(budgetId: string | null, callId: string | null) {
  return useQuery({
    queryKey: [ROOT.aiCall, budgetId, callId],
    queryFn: async () => {
      const { data } = await apiClient.get<AICallDetail>(`/${budgetId}/ai/calls/${callId}`)
      return data
    },
    enabled: !!budgetId && !!callId,
  })
}

/** Drop every stored prompt and response, keeping the list of calls. */
export function usePurgeCallPayloads(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data } = await apiClient.delete<{ removed: number }>(`/${budgetId}/ai/calls/payloads`)
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.aiCalls] })
      qc.invalidateQueries({ queryKey: [ROOT.aiCall] })
    },
  })
}

/** Summarise everything but the last exchange now, instead of waiting for the
 *  chat to fill. */
export function useSummariseConversation(budgetId: string | null) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (conversationId: string) => {
      const { data } = await apiClient.post<ConversationDetail>(
        `/${budgetId}/ai/conversations/${conversationId}/summarise`
      )
      return data
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: [ROOT.aiConversations] })
      qc.invalidateQueries({ queryKey: [ROOT.aiConversation] })
      qc.invalidateQueries({ queryKey: [ROOT.aiCalls] })
    },
  })
}
