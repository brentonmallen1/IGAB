import type { ChatMessage } from '../../../api/aiChat'
import { AnswerCard } from './AnswerCard'
import './ChatTranscript.css'

/** What you asked. Plain text on the right, so the answers are the only boxes. */
export function UserMessage({ children }: { children: string }) {
  return (
    <div className="chat-msg chat-msg--user">
      <span className="chat-msg__who">You</span>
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
export function ChatTranscript({ messages }: { messages: ChatMessage[] }) {
  return (
    <>
      {messages.map((message) =>
        message.role === 'assistant' ? (
          <AnswerCard
            key={message.id}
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
          message.role === 'user' && <UserMessage key={message.id}>{message.content}</UserMessage>
        )
      )}
    </>
  )
}
