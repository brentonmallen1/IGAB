import { MessageSquarePlus, PanelRight, PanelRightDashed, X } from 'lucide-react'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useAIStatus } from '../../../api/ai'
import { ChatSwitcher } from './ChatSwitcher'
import { ChatThread } from './ChatThread'
import { standingNote } from './standingNote'
import { useChatPanelResize } from './useChatPanelResize'
import { useFloatingPanel } from './useFloatingPanel'
import './ChatPanel.css'

/**
 * The assistant: floating over the page by default, or docked beside it.
 *
 * Floating keeps the page its full width and reads as the assistant rather
 * than a fourth column. Docking is one button away for when the figures being
 * asked about must stay in view: a panel that covers the register hides the
 * thing being discussed, which is why docked was once the only way.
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
  const docked = useUIStore((s) => s.chatPanelDocked)
  const setDocked = useUIStore((s) => s.setChatPanelDocked)
  const { data: status } = useAIStatus()
  const { handleProps } = useChatPanelResize()
  const isMobile = useIsMobile()
  const floating = open && status?.enabled === true && !isMobile && !docked
  useFloatingPanel(floating, width)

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
            onClick={() => setDocked(!docked)}
            title={docked ? 'Float over the page' : 'Dock beside the page'}
            aria-label={docked ? 'Float over the page' : 'Dock beside the page'}
            aria-pressed={docked}
          >
            {docked ? <PanelRightDashed size={15} /> : <PanelRight size={15} />}
          </button>
        )}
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
      className={`chat-panel ${docked ? '' : 'chat-panel--floating'}`}
      aria-label="Budget assistant"
      style={{ '--chat-panel-width': `${width}px` } as React.CSSProperties}
    >
      <div className="chat-panel__resize" {...handleProps} />
      {body}
    </aside>
  )
}
