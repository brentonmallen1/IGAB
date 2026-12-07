import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronUp, Trash2, X } from 'lucide-react'
import { useConversations } from '../../../api/aiChat'
import { useFormatters } from '../../../hooks/useFormatters'
import { useUIStore } from '../../../stores/uiStore'
import { useCurrentUser } from '../../../api/auth'
import { buildChatList, tabTitle, type ChatListEntry } from './chatList'
import { NEW_CHAT } from './standingNote'
import { useDeleteChat } from './useDeleteChat'
import { aiActivityTabPath } from '../../../pages/AIActivityPage/aiActivityTabs'
import { Button, IconButton, SearchInput } from '../../ui'

/**
 * The current chat's name, and the way to another one.
 *
 * Replaces the tab strip. A strip showed two or three truncated titles in
 * 360px and nothing of the chats that were not open; this shows every chat,
 * searchable, in the room the strip used. Open chats are still all running —
 * the threads stay mounted (ChatPanel) and one answering in the background
 * says so here.
 */
export function ChatSwitcher({ budgetId }: { budgetId: string | null }) {
  const tabs = useUIStore((s) => s.chatTabs)
  const activeKey = useUIStore((s) => s.activeChatTab)
  const answering = useUIStore((s) => s.chatTabsAnswering)
  const selectTab = useUIStore((s) => s.selectChatTab)
  const closeTab = useUIStore((s) => s.closeChatTab)
  const openConversation = useUIStore((s) => s.openChatConversation)
  const { data: conversations } = useConversations(budgetId)
  const { formatDate } = useFormatters()
  const meId = useCurrentUser().data?.id

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  const active = tabs.find((t) => t.key === activeKey) ?? tabs[0]
  const title = active ? tabTitle(active, conversations) : NEW_CHAT
  const list = useMemo(
    () => buildChatList({ tabs, activeKey, answering, conversations, query, meId }),
    [tabs, activeKey, answering, conversations, query, meId]
  )
  const othersAnswering = tabs.some((t) => t.key !== activeKey && answering.has(t.key))

  function close() {
    setOpen(false)
    setQuery('')
  }

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])

  function pick(entry: ChatListEntry) {
    if (entry.tabKey) selectTab(entry.tabKey)
    else if (entry.conversationId) openConversation(entry.conversationId)
    close()
  }

  return (
    <div
      className="chat-switcher"
      ref={root}
      onKeyDown={(e) => {
        // Escape closes the list, not the panel or the sheet under it.
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          close()
        }
      }}
    >
      <Button
        variant="ghost"
        size="sm"
        className="chat-switcher__current"
        onClick={() => (open ? close() : setOpen(true))}
        aria-expanded={open}
        aria-haspopup="true"
        title="Switch chats"
      >
        <span className="chat-switcher__title">{title}</span>
        {othersAnswering && (
          <span className="chat-switcher__dot" role="img" aria-label="Another chat is answering" />
        )}
        {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
      </Button>

      {open && (
        <div className="chat-switcher__panel">
          <SearchInput
            ref={search}
            size="sm"
            type="text"
            className="chat-switcher__search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
            placeholder="Search chats"
            aria-label="Search chats"
          />

          <div className="chat-switcher__scroll">
            {list.open.length > 0 && <h3 className="chat-switcher__group">Open now</h3>}
            {list.open.map((entry) => (
              <div
                key={entry.id}
                className={`chat-switcher__row ${entry.active ? 'chat-switcher__row--active' : ''}`}
              >
                <button
                  type="button"
                  data-raw-control="option"
                  className="chat-switcher__pick"
                  onClick={() => pick(entry)}
                  aria-current={entry.active ? 'true' : undefined}
                >
                  <span className="chat-switcher__name">{entry.title}</span>
                  {entry.answering ? (
                    <span className="chat-switcher__meta">answering</span>
                  ) : (
                    entry.startedBy && (
                      <span className="chat-switcher__meta">{entry.startedBy}</span>
                    )
                  )}
                </button>
                {!entry.answering && <DeleteChat budgetId={budgetId} entry={entry} />}
                <IconButton
                  size="sm"
                  noTooltip
                  className="chat-switcher__close"
                  label={`Close ${entry.title}`}
                  title="Close this chat. It stays in your history."
                  icon={<X />}
                  onClick={() => entry.tabKey && closeTab(entry.tabKey)}
                />
              </div>
            ))}

            {list.recent.length > 0 && <h3 className="chat-switcher__group">Earlier</h3>}
            {list.recent.map((entry) => (
              <div key={entry.id} className="chat-switcher__row">
                <button
                  type="button"
                  data-raw-control="option"
                  className="chat-switcher__pick"
                  onClick={() => pick(entry)}
                >
                  <span className="chat-switcher__name">{entry.title}</span>
                  {entry.updatedAt && (
                    <span className="chat-switcher__meta">
                      {entry.startedBy && `${entry.startedBy} · `}
                      {formatDate(entry.updatedAt.slice(0, 10))}
                    </span>
                  )}
                </button>
                <DeleteChat budgetId={budgetId} entry={entry} />
              </div>
            ))}

            {list.open.length === 0 && list.recent.length === 0 && (
              <p className="chat-switcher__empty">No chats match “{query.trim()}”.</p>
            )}
          </div>

          <Link to={aiActivityTabPath('chats')} className="chat-switcher__all" onClick={close}>
            All chats in AI Activity
          </Link>
        </div>
      )}
    </div>
  )
}

/** Delete a stored chat from the list. A chat with nothing sent yet has
 *  nothing stored, and is closed instead. */
function DeleteChat({ budgetId, entry }: { budgetId: string | null; entry: ChatListEntry }) {
  const deleteChat = useDeleteChat(budgetId)
  if (!entry.conversationId) return null
  const id = entry.conversationId
  return (
    <IconButton
      variant="remove"
      size="sm"
      noTooltip
      className="chat-switcher__close"
      label={`Delete ${entry.title}`}
      title="Delete this chat"
      icon={<Trash2 />}
      onClick={() => void deleteChat(id, entry.title)}
    />
  )
}
