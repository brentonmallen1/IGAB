import { Fragment, useId, useState } from 'react'
import type { ChatMessage } from '../../../api/aiChat'
import { useCurrentUser } from '../../../api/auth'
import { apiErrorMessage } from '../../../api/client'
import { AnswerCard } from './AnswerCard'
import { askerLabel } from './chatPeople'
import { MessageActions } from './MessageActions'
import './ChatTranscript.css'

/** What was asked. Plain text on the right, so the answers are the only
 *  boxes. `who` is the asker's name when it was not you. */
export function UserMessage({
  children,
  who = 'You',
  onEdit,
}: {
  children: string
  who?: string
  /** Put this question back in the composer, where one is being typed. */
  onEdit?: () => void
}) {
  return (
    <div className="chat-msg chat-msg--user">
      <span className="chat-msg__who">{who}</span>
      <div className="chat-msg__body">{children}</div>
      <MessageActions text={children} onEdit={onEdit} />
    </div>
  )
}

/**
 * A conversation that could not be loaded, said so, with a way to try again.
 * Without it a failed load drew an empty chat — an old one opened blank, and
 * the answer before a follow-up vanished — with no sign anything was wrong.
 */
export function ChatLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="chat-msg__error" role="alert">
      <span>
        {apiErrorMessage(error, 'This chat could not be loaded.')} Its messages are still saved.
      </span>
      <button type="button" className="chat-msg__retry" onClick={onRetry}>
        Try again
      </button>
    </div>
  )
}

/**
 * The persisted messages of one conversation.
 *
 * One rendering for both places a past conversation appears — the assistant
 * panel and the Chats tab of AI Activity. What the model looked up, the
 * answer, and whether its figures were in the budget travel together; a
 * second transcript that dropped one of them would be the one people read
 * when checking the model's work.
 */
export function ChatTranscript({
  messages,
  summarisedThrough = null,
  summary = null,
  onEditQuestion,
  onAskAgain,
}: {
  messages: ChatMessage[]
  /** In the panel: put a question back in the box. Absent in AI Activity. */
  onEditQuestion?: (question: string) => void
  /** In the panel: ask the latest answer's question again. */
  onAskAgain?: (question: string) => void
  /** The last message the running summary covers, when there is one. */
  summarisedThrough?: string | null
  /** That summary, to show on request. */
  summary?: string | null
}) {
  const meId = useCurrentUser().data?.id
  const lastAnswer = [...messages].reverse().find((m) => m.role === 'assistant')
  // The question the latest answer was to: the last one asked before it.
  const lastQuestion = lastAnswer
    ? [...messages.slice(0, messages.indexOf(lastAnswer))].reverse().find((m) => m.role === 'user')
        ?.content
    : undefined
  return (
    <>
      {messages.map((message) => (
        <Fragment key={message.id}>
          <Message
            message={message}
            meId={meId}
            onEdit={
              onEditQuestion && message.role === 'user'
                ? () => onEditQuestion(message.content)
                : undefined
            }
            onAskAgain={
              onAskAgain && message === lastAnswer && lastQuestion
                ? () => onAskAgain(lastQuestion)
                : undefined
            }
          />
          {/* Everything above this line is still here to read; the assistant
              now works from a summary of it. Saying where that starts is what
              makes "it forgot what I said earlier" explicable. */}
          {message.id === summarisedThrough && <SummaryDivider summary={summary} />}
        </Fragment>
      ))}
    </>
  )
}

/**
 * Where the summary starts, and the summary itself on request. "It forgot
 * what I said earlier" is only checkable if what it was left with can be read.
 */
function SummaryDivider({ summary }: { summary: string | null }) {
  const [shown, setShown] = useState(false)
  const id = useId()
  return (
    <>
      <div className="chat-divider" role="separator">
        <span>The assistant works from a summary of everything above</span>
        {summary && (
          <button
            type="button"
            className="chat-divider__show"
            onClick={() => setShown((s) => !s)}
            aria-expanded={shown}
            aria-controls={id}
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {summary && shown && (
        <p id={id} className="chat-divider__summary">
          {summary}
        </p>
      )}
    </>
  )
}

function Message({
  message,
  meId,
  onEdit,
  onAskAgain,
}: {
  message: ChatMessage
  meId: string | undefined
  onEdit?: () => void
  onAskAgain?: () => void
}) {
  return (
    <>
      {message.role === 'assistant' ? (
        <AnswerCard
          id={message.id}
          content={message.content}
          thinking={message.thinking}
          thinkingMs={message.thinking_ms}
          grounding={message.grounding}
          actions={message.actions ?? []}
          memories={message.memories ?? []}
          onAskAgain={onAskAgain}
          tools={(message.tool_calls ?? []).map((t) => ({
            name: t.name,
            arguments: t.arguments,
            resolved_arguments: t.resolved_arguments ?? t.arguments,
            delegates_to: t.delegates_to,
            rows: t.row_count,
            truncated: t.truncated,
            duration_ms: t.duration_ms,
            error: t.error,
          }))}
        />
      ) : (
        message.role === 'user' && (
          <UserMessage who={askerLabel(message, meId)} onEdit={onEdit}>
            {message.content}
          </UserMessage>
        )
      )}
    </>
  )
}
