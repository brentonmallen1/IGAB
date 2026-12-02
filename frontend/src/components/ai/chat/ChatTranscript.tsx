import { Fragment } from 'react'
import type { ChatMessage } from '../../../api/aiChat'
import { useCurrentUser } from '../../../api/auth'
import { AnswerCard } from './AnswerCard'
import { askerLabel } from './chatPeople'
import './ChatTranscript.css'

/** What was asked. Plain text on the right, so the answers are the only
 *  boxes. `who` is the asker's name when it was not you. */
export function UserMessage({ children, who = 'You' }: { children: string; who?: string }) {
  return (
    <div className="chat-msg chat-msg--user">
      <span className="chat-msg__who">{who}</span>
      <div className="chat-msg__body">{children}</div>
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
}: {
  messages: ChatMessage[]
  /** The last message the running summary covers, when there is one. */
  summarisedThrough?: string | null
}) {
  const meId = useCurrentUser().data?.id
  return (
    <>
      {messages.map((message) => (
        <Fragment key={message.id}>
          <Message message={message} meId={meId} />
          {/* Everything above this line is still here to read; the assistant
              now works from a summary of it. Saying where that starts is what
              makes "it forgot what I said earlier" explicable. */}
          {message.id === summarisedThrough && (
            <div className="chat-divider" role="separator">
              <span>The assistant works from a summary of everything above</span>
            </div>
          )}
        </Fragment>
      ))}
    </>
  )
}

function Message({ message, meId }: { message: ChatMessage; meId: string | undefined }) {
  return (
    <>
      {message.role === 'assistant' ? (
        <AnswerCard
          id={message.id}
          content={message.content}
          thinking={message.thinking}
          thinkingMs={message.thinking_ms}
          grounding={message.grounding}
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
          <UserMessage who={askerLabel(message, meId)}>{message.content}</UserMessage>
        )
      )}
    </>
  )
}
