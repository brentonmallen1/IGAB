import { today } from '../../../utils/dates'
import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  streamChat,
  type ChatStreamEvent,
  type Grounding,
  type ToolCallEvent,
} from '../../../api/chatStream'
import type { AIStatus } from '../../../api/ai'
import { invalidateAfterAction, type ChatAction, type ChatMemory } from '../../../api/aiChat'
import { ROOT } from '../../../api/queryKeys'
import type { PageContext } from './pageContext'

export interface PendingTurn {
  /** What the user asked, echoed immediately. */
  question: string
  /** The conversation the server filed this turn under, once it says. */
  conversationId: string | null
  /** Prose so far. */
  answer: string
  thinking: string
  /** How long it reasoned so far, as the server timed it. Null before any. */
  thinkingMs: number | null
  /** Tool calls in flight or finished, in order. */
  tools: ToolCallEvent[]
  usage: {
    prompt: number | null
    eval: number | null
    /** How full the chat is after this answer, as the server measured it. */
    fill: number | null
    nearlyFull: boolean
  } | null
  /** Changes proposed so far in this answer, in order. */
  actions: ChatAction[]
  /** Things kept in memory so far in this answer, in order. */
  memories: ChatMemory[]
  /** Older messages are being summarised before the answer starts. */
  summarising: boolean
  /** Whether the figures in the answer came from the budget. */
  grounding: Grounding | null
  error: string | null
  /** False when the model cannot look anything up. */
  toolsAvailable: boolean
  streaming: boolean
  /**
   * The persisted assistant message, once the server names it.
   *
   * The panel keeps drawing this turn until that id appears in the refetched
   * conversation. Hiding it the moment the stream ended made the answer vanish
   * for a whole round trip while the query caught up.
   */
  messageId: string | null
}

const EMPTY: PendingTurn = {
  question: '',
  conversationId: null,
  answer: '',
  thinking: '',
  thinkingMs: null,
  tools: [],
  usage: null,
  actions: [],
  memories: [],
  summarising: false,
  grounding: null,
  error: null,
  toolsAvailable: true,
  streaming: false,
  messageId: null,
}

/**
 * Fold one stream event into the turn.
 *
 * A table rather than a switch inside the loop: each case is independently
 * readable, and an event kind this client does not know about leaves the turn
 * untouched instead of needing a default branch.
 */
type Collected = Extract<ChatStreamEvent, { type: 'action' | 'memory' }>

const COLLECTED: ReadonlySet<string> = new Set(['action', 'memory'])

function isCollected(event: ChatStreamEvent): event is Collected {
  return COLLECTED.has(event.type)
}

/** Things an answer did besides say something: a change proposed, a memory
 *  kept. Each is added to its list, in the order it happened. */
function collect(turn: PendingTurn, event: Collected): PendingTurn {
  return event.type === 'action'
    ? { ...turn, actions: [...turn.actions, event.action] }
    : // Brought up to date within one answer, it is still one memory.
      {
        ...turn,
        memories: [...turn.memories.filter((m) => m.id !== event.memory.id), event.memory],
      }
}

export function applyEvent(turn: PendingTurn, event: ChatStreamEvent): PendingTurn {
  // What an answer did besides say something has its own, smaller, switch.
  if (isCollected(event)) return collect(turn, event)
  switch (event.type) {
    case 'start':
      return {
        ...turn,
        toolsAvailable: event.tools,
        conversationId: event.conversation_id,
      }
    case 'thinking':
      return { ...turn, thinking: turn.thinking + event.delta }
    case 'thought':
      return { ...turn, thinkingMs: event.ms }
    case 'token':
      return { ...turn, answer: turn.answer + event.delta }
    case 'retract':
      // What was shown was a preamble to a lookup. The answer starts over.
      return { ...turn, answer: '' }
    case 'tool_call':
      return {
        ...turn,
        tools: [...turn.tools, { name: event.name, arguments: event.arguments }],
      }
    case 'tool_result':
      return { ...turn, tools: withResult(turn.tools, event.result) }
    case 'usage':
      return {
        ...turn,
        usage: {
          prompt: event.prompt_tokens,
          eval: event.eval_tokens,
          fill: event.fill,
          nearlyFull: event.nearly_full,
        },
      }
    case 'summarising':
      return { ...turn, summarising: true }
    case 'summarised':
      return { ...turn, summarising: false }
    case 'grounding':
      return { ...turn, grounding: event.grounding }
    case 'error':
      return { ...turn, error: event.message }
    case 'done':
      return { ...turn, streaming: false, messageId: event.message_id }
  }
}

/**
 * Replace an announced tool call with its finished form.
 *
 * Matched from the end on name plus "has not resolved yet", so a model calling
 * the same tool twice in one turn updates the right one.
 */
function withResult(tools: ToolCallEvent[], result: ToolCallEvent): ToolCallEvent[] {
  const next = [...tools]
  for (let i = next.length - 1; i >= 0; i -= 1) {
    if (next[i].name === result.name && !next[i].resolved_arguments) {
      next[i] = result
      return next
    }
  }
  return [...next, result]
}

/**
 * Drives one streamed answer.
 *
 * The in-flight turn lives here rather than in React Query, which is for
 * server state that can be refetched — a half-received answer can not be.
 * Once the stream finishes, the conversation query is invalidated and the
 * persisted messages take over, so there is exactly one rendering of a
 * finished turn.
 */
export function useChatStream(budgetId: string | null) {
  const [turn, setTurn] = useState<PendingTurn>(EMPTY)
  const abort = useRef<AbortController | null>(null)
  const qc = useQueryClient()

  const cancel = useCallback(() => {
    abort.current?.abort()
    abort.current = null
    setTurn((t) => ({ ...t, streaming: false }))
  }, [])

  const reset = useCallback(() => setTurn(EMPTY), [])

  const send = useCallback(
    async (
      message: string,
      options: {
        conversationId: string | null
        pageContext: PageContext | null
        /** A model picked for this chat that the server does not know of yet. */
        model?: string | null
      }
    ): Promise<string | null> => {
      if (!budgetId) return null
      abort.current?.abort()
      const controller = new AbortController()
      abort.current = controller

      setTurn({ ...EMPTY, question: message, streaming: true })
      let conversationId = options.conversationId
      let lastTool: string | null = null

      try {
        for await (const event of streamChat({
          budgetId,
          message,
          conversationId,
          pageContext: options.pageContext,
          clientToday: today(),
          model: options.model ?? null,
          signal: controller.signal,
        })) {
          setTurn((t) => applyEvent(t, event))
          if (event.type === 'tool_call') lastTool = event.name
          // A page read is kept as a reading of that link; a wish for it
          // now shows what the page said.
          if (event.type === 'tool_result' && lastTool === 'read_link') {
            void qc.invalidateQueries({ queryKey: [ROOT.wishlist, budgetId] })
          }
          // A setting let a change through without asking. The budget, the
          // wishlist and the change history are now out of date behind the
          // panel, exactly as they are after a Confirm.
          if (event.type === 'action' && event.action.status === 'applied') {
            invalidateAfterAction(qc, budgetId)
          }
          if (event.type === 'start') {
            conversationId = event.conversation_id
            // The server's word on how much it may do, as of this message.
            // The status query is cached for minutes and only the admin's own
            // client hears about a settings change, so without this another
            // member kept reading "nothing happens until you confirm" after
            // that stopped being true.
            const trust = event.trust
            if (trust) {
              qc.setQueryData<AIStatus>([ROOT.aiStatus], (status) =>
                status && status.chat_trust !== trust ? { ...status, chat_trust: trust } : status
              )
            }
          }
        }
      } catch (err) {
        // An abort is the user closing the panel, not a failure to report.
        if ((err as Error)?.name !== 'AbortError') {
          setTurn((t) => ({
            ...t,
            error: (err as Error)?.message ?? 'The chat stopped unexpectedly.',
            streaming: false,
          }))
        } else {
          setTurn((t) => ({ ...t, streaming: false }))
        }
      } finally {
        // Also covers a body that ended without a `done` frame, which would
        // otherwise latch `streaming` true and leave a spinner forever.
        setTurn((t) => (t.streaming ? { ...t, streaming: false } : t))
        abort.current = null
        qc.invalidateQueries({ queryKey: [ROOT.aiConversations] })
        qc.invalidateQueries({ queryKey: [ROOT.aiConversation] })
        qc.invalidateQueries({ queryKey: [ROOT.aiCalls] })
        // Cheap, and only stale if this answer kept something.
        qc.invalidateQueries({ queryKey: [ROOT.aiMemories] })
      }

      return conversationId
    },
    [budgetId, qc]
  )

  return { turn, send, cancel, reset }
}
