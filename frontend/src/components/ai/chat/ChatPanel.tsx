import { MessageSquarePlus, X } from 'lucide-react'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useAIStatus } from '../../../api/ai'
import { ChatSwitcher } from './ChatSwitcher'
import { ChatThread } from './ChatThread'
import { standingNote } from './standingNote'
import { useChatPanelResize } from './useChatPanelResize'
import './ChatPanel.css'

/**
 * The assistant, beside the page rather than over it.
 *
 * In-flow rather than a floating drawer on purpose: the questions worth asking
 * here are about the figures on screen, and a panel that covers the register
 * hides the thing being discussed.
 *
 * Several chats can be open at once. Each keeps its own thread mounted, so
 * an answer keeps arriving in one while you ask something else in another;
 * the title in the header is how you move between them.
 */
export function ChatPanel() {
  const budgetId = useAppStore((s) => s.currentBudgetId)
  const open = useUIStore((s) => s.chatPanelOpen)
  const width = useUIStore((s) => s.chatPanelWidth)
  const setOpen = useUIStore((s) => s.setChatPanelOpen)
  const tabs = useUIStore((s) => s.chatTabs)
  const activeKey = useUIStore((s) => s.activeChatTab)
  const newTab = useUIStore((s) => s.newChatTab)
  const { data: status } = useAIStatus()
  const { handleProps } = useChatPanelResize()
  const isMobile = useIsMobile()

  if (!open || status?.enabled !== true) return null

  const body = (
    <>
      {/* The sheet draws its own title and close button on a phone, so the
          close button is not repeated there. */}
      <header className="chat-panel__header">
        <ChatSwitcher budgetId={budgetId} />
        <button
          type="button"
          className="chat-panel__icon"
          onClick={newTab}
          title="New chat"
          aria-label="Start a new chat"
        >
          <MessageSquarePlus size={15} />
        </button>
        {!isMobile && (
          <button
            type="button"
            className="chat-panel__icon"
            onClick={() => setOpen(false)}
            title="Close"
            aria-label="Close the assistant"
          >
            <X size={15} />
          </button>
        )}
      </header>

      {tabs.map((tab) => (
        <ChatThread key={tab.key} budgetId={budgetId} tab={tab} active={tab.key === activeKey} />
      ))}

      {/* Always on screen on a desktop rather than in an empty state the
          first question destroys: "it cannot move your money" is a trust
          property, and it is most worth reading beside an answer suggesting
          that you do. A phone keeps it in the options sheet. */}
      {!isMobile && (
        <p className="chat-panel__standing-note" id="chat-send-hint">
          {standingNote(status?.chat_trust)} Enter sends.
        </p>
      )}
    </>
  )

  // The same body in the app's sheet on a phone, which is where the focus
  // trap, the overlay-stack registration Escape reads, Android-back
  // dismissal and the safe-area insets come from. Closing the sheet hides
  // the threads; it does not stop an answer that is still arriving.
  if (isMobile) {
    return (
      <BottomSheet
        open
        onClose={() => setOpen(false)}
        title="Ask about your budget"
        height="full"
        historyKey="ai-chat"
        closeLabel="Close the assistant"
      >
        <div className="chat-panel chat-panel--sheet">{body}</div>
      </BottomSheet>
    )
  }

  return (
    <aside
      className="chat-panel"
      aria-label="Budget assistant"
      style={{ '--chat-panel-width': `${width}px` } as React.CSSProperties}
    >
      <div className="chat-panel__resize" {...handleProps} />
      {body}
    </aside>
  )
}
