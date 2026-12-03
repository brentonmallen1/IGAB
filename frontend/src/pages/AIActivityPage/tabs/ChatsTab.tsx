import { useState } from 'react'
import { ChevronDown, ChevronRight, MessageSquareText, PanelRightOpen, Trash2 } from 'lucide-react'
import { useUIStore } from '../../../stores/uiStore'
import { useConversation, useConversations } from '../../../api/aiChat'
import { useFormatters } from '../../../hooks/useFormatters'
import { useCurrentUser } from '../../../api/auth'
import { ChatLoadError, ChatTranscript } from '../../../components/ai/chat/ChatTranscript'
import { useDeleteChat } from '../../../components/ai/chat/useDeleteChat'
import { someoneElse } from '../../../components/ai/chat/chatPeople'

/**
 * Past conversations.
 *
 * A row opens in place to the full transcript — the answers, what each one
 * looked up, and whether its figures were in the budget — so checking the
 * model's work does not require putting the conversation back in the panel.
 * "Continue" does that, for picking a thread back up.
 */
export function ChatsTab({ budgetId }: { budgetId: string }) {
  const { data, isLoading } = useConversations(budgetId)
  const deleteChat = useDeleteChat(budgetId)
  const { formatDate } = useFormatters()
  const meId = useCurrentUser().data?.id
  const [openId, setOpenId] = useState<string | null>(null)

  if (isLoading) return <div className="ai-activity__empty">Loading…</div>

  const conversations = data ?? []
  if (conversations.length === 0) {
    return (
      <div className="ai-activity__empty">
        No conversations yet. Open the assistant from the header and ask something about your
        budget.
      </div>
    )
  }

  return (
    <div className="ai-activity__list scroll-fill">
      {conversations.map((conversation) => {
        const open = openId === conversation.id
        const title = conversation.title ?? 'Untitled'
        const startedBy = someoneElse(conversation, meId)
        return (
          <div key={conversation.id} className={`ai-chat ${open ? 'ai-chat--open' : ''}`}>
            <div className="ai-chat-row">
              <button
                type="button"
                className="ai-chat-row__open"
                onClick={() => setOpenId(open ? null : conversation.id)}
                aria-expanded={open}
              >
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <MessageSquareText size={13} />
                <span className="ai-chat-row__title">{title}</span>
                <span className="ai-chat-row__meta">
                  {startedBy && `${startedBy} · `}
                  {conversation.message_count} message
                  {conversation.message_count === 1 ? '' : 's'} ·{' '}
                  {formatDate(conversation.updated_at.slice(0, 10))}
                </span>
              </button>
              <ContinueButton conversationId={conversation.id} title={title} />
              <button
                type="button"
                className="ai-chat-row__delete"
                aria-label={`Delete ${title}`}
                title="Delete"
                onClick={() => void deleteChat(conversation.id, title)}
              >
                <Trash2 size={13} />
              </button>
            </div>
            {open && <ConversationDetail budgetId={budgetId} conversationId={conversation.id} />}
          </div>
        )
      })}
    </div>
  )
}

/** Show the conversation in the assistant panel, in its own tab. */
function ContinueButton({ conversationId, title }: { conversationId: string; title: string }) {
  const openConversation = useUIStore((s) => s.openChatConversation)
  const setPanelOpen = useUIStore((s) => s.setChatPanelOpen)
  return (
    <button
      type="button"
      className="ai-chat-row__continue"
      aria-label={`Continue ${title} in the assistant`}
      title="Continue in the assistant"
      onClick={() => {
        openConversation(conversationId)
        setPanelOpen(true)
      }}
    >
      <PanelRightOpen size={13} />
    </button>
  )
}

function ConversationDetail({
  budgetId,
  conversationId,
}: {
  budgetId: string
  conversationId: string
}) {
  const { data, isLoading, error, refetch } = useConversation(budgetId, conversationId)
  if (isLoading) return <div className="ai-chat__detail">Loading…</div>
  if (!data) {
    return error ? (
      <div className="ai-chat__detail">
        <ChatLoadError error={error} onRetry={() => void refetch()} />
      </div>
    ) : null
  }
  return (
    <div className="ai-chat__detail">
      <ChatTranscript
        messages={data.messages}
        summarisedThrough={data.summarised_through_message_id}
        summary={data.summary}
      />
    </div>
  )
}
