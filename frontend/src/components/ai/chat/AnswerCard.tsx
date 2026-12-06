import { useId, useState, type ReactNode } from 'react'
import { AlertTriangle, Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import type { ChatAction, ChatMemory } from '../../../api/aiChat'
import type { Grounding, ToolCallEvent } from '../../../api/chatStream'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { ActionCard } from './ActionCard'
import { MemoryNote } from './MemoryNote'
import { MessageActions } from './MessageActions'
import { Markdown } from '../../common/Markdown'
import { CHAT_FIGURES } from './figures'
import { groundingNote } from './groundingNote'
import { ToolList } from './ToolTrace'
import {
  answerSummary,
  lookupOut,
  lookupsLabel,
  provenanceLabel,
  thinkingLabel,
} from './answerLabels'
import './AnswerCard.css'

export interface AnswerCardProps {
  /** What the fold state is kept under: the message id, or a stand-in while
   *  the answer has none yet. */
  id: string
  content: string
  thinking: string | null
  thinkingMs: number | null
  tools: ToolCallEvent[]
  grounding: Grounding | null
  /** The answer is still arriving. */
  live?: boolean
  /** What it is doing before the first word, when that is not the usual
   *  thinking or reading — summarising older messages, say. */
  working?: string | null
  /** Drawn under the body: the failure and its retry. */
  children?: ReactNode
  /** Changes this answer proposed. Shown under it, each with its buttons. */
  actions?: ChatAction[]
  /** What this answer kept in memory. Each is said, with a way to undo it. */
  memories?: ChatMemory[]
  /** For the latest answer: ask its question again for a fresh one. */
  onAskAgain?: () => void
}

/**
 * One answer: how it was reached, what it says, and whether its figures were
 * in the budget.
 *
 * The same component draws the answer that is still arriving and the one read
 * back from the server. They were two separate blocks of markup, which is why
 * reasoning was stored with every answer and shown by neither.
 *
 * Folding is the reader's, never automatic: a card that shut itself when the
 * next answer came would move the text out from under whoever was reading it.
 */
export function AnswerCard({
  id,
  content,
  thinking,
  thinkingMs,
  tools,
  grounding,
  live = false,
  working = null,
  children,
  actions = [],
  memories = [],
  onAskAgain,
}: AnswerCardProps) {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const collapsed = useUIStore((s) => s.collapsedAnswers.has(id))
  const toggle = useUIStore((s) => s.toggleAnswerCollapsed)
  const isMobile = useIsMobile()
  const bodyId = useId()

  const hasThinking = Boolean(thinking)
  // Reasoning is still arriving until the first word of the answer does.
  const thinkingLive = live && hasThinking && !content && !lookupOut(tools)
  const summary = answerSummary(content)

  return (
    <article className={`answer ${collapsed ? 'answer--collapsed' : ''}`}>
      <button
        type="button"
        data-raw-control="row"
        className="answer__head"
        onClick={() => toggle(id)}
        aria-expanded={!collapsed}
        aria-controls={bodyId}
      >
        {collapsed ? <ChevronRight size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
        <span className="answer__who">
          {collapsed && summary ? summary : live ? 'Assistant is answering' : 'Assistant'}
        </span>
        {live && <Loader2 size={12} className="chat-msg__spin" aria-hidden />}
      </button>

      <div id={bodyId} hidden={collapsed}>
        {isMobile ? (
          (hasThinking || tools.length > 0) && (
            <Fold
              label={provenanceLabel({
                hasThinking,
                thinkingMs,
                tools,
                live: thinkingLive,
              })}
            >
              {hasThinking && <p className="answer__thinking">{thinking}</p>}
              {tools.length > 0 && <ToolList tools={tools} />}
            </Fold>
          )
        ) : (
          <>
            {hasThinking && (
              <Fold label={thinkingLabel(thinkingMs, thinkingLive)}>
                <p className="answer__thinking">{thinking}</p>
              </Fold>
            )}
            {tools.length > 0 && (
              <Fold label={lookupsLabel(tools, live)}>
                <ToolList tools={tools} />
              </Fold>
            )}
          </>
        )}

        {content && (
          <div className="answer__body">
            <Markdown figures={CHAT_FIGURES}>{content}</Markdown>
          </div>
        )}
        {live && !content && (
          <div className="answer__working">
            {working ?? (tools.length > 0 ? 'Reading your budget…' : 'Thinking…')}
          </div>
        )}
        {budgetId &&
          actions.map((action) => (
            <ActionCard key={action.id} budgetId={budgetId} action={action} />
          ))}
        {budgetId &&
          memories.map((memory) => (
            <MemoryNote key={memory.id} budgetId={budgetId} memory={memory} />
          ))}
        {children}
        {!live && <GroundingLine grounding={grounding} />}
        {!live && content && <MessageActions text={content} onAskAgain={onAskAgain} />}
      </div>
    </article>
  )
}

/** One closed row inside the card that opens to show how the answer was reached. */
function Fold({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="answer__fold">
      <button
        type="button"
        data-raw-control="row"
        className="answer__fold-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
        <span>{label}</span>
      </button>
      {open && <div className="answer__fold-body">{children}</div>}
    </div>
  )
}

/**
 * Whether the answer's figures came from the budget.
 *
 * Under the answer rather than in a fold: it is about the text just read, and
 * a warning behind a chevron is a warning nobody sees.
 */
function GroundingLine({ grounding }: { grounding: Grounding | null }) {
  const note = groundingNote(grounding)
  if (note.tone === 'none') return null
  return (
    <p
      className={`chat-grounding chat-grounding--${note.tone}`}
      role={note.tone === 'warn' ? 'status' : undefined}
    >
      {note.tone === 'warn' ? (
        <AlertTriangle size={12} aria-hidden />
      ) : (
        <Check size={12} aria-hidden />
      )}
      <span>{note.text}</span>
    </p>
  )
}
