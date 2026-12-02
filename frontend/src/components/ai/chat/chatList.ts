import type { Conversation } from '../../../api/aiChat'
import { someoneElse } from './chatPeople'
import type { ChatTab } from './chatTabs'
import { NEW_CHAT } from './standingNote'

/**
 * What the chat switcher lists, and what each chat is called.
 *
 * Pure: the header button and the list both ask here for a chat's name, so
 * they cannot disagree, and every rule about what is listed where is a
 * one-line test.
 */

/** The server's title once the list has it, the first question until then,
 *  and a placeholder before either. */
export function tabTitle(tab: ChatTab, conversations: Conversation[] | undefined): string {
  const listed = conversations?.find((c) => c.id === tab.conversationId)?.title
  return listed ?? tab.label ?? NEW_CHAT
}

export interface ChatListEntry {
  /** Unique within the list. */
  id: string
  title: string
  /** The open tab showing it, if one is. */
  tabKey: string | null
  conversationId: string | null
  active: boolean
  /** An answer is arriving in it right now. */
  answering: boolean
  /** When it was last added to, for chats that are not open. */
  updatedAt: string | null
  /** Who started it, when that was not the person looking. */
  startedBy: string | null
}

export interface ChatList {
  /** Chats open in the panel, in tab order. Several can answer at once. */
  open: ChatListEntry[]
  /** Stored chats that are not open, most recent first as served. */
  recent: ChatListEntry[]
}

export function buildChatList(input: {
  tabs: ChatTab[]
  activeKey: string | null
  answering: ReadonlySet<string>
  conversations: Conversation[] | undefined
  query: string
  /** The signed-in person, so their own chats carry no name. */
  meId: string | null | undefined
}): ChatList {
  const q = input.query.trim().toLowerCase()
  const matches = (title: string) => !q || title.toLowerCase().includes(q)
  const openIds = new Set(input.tabs.map((t) => t.conversationId).filter(Boolean))
  const startedBy = (c: Conversation | undefined) => (c ? someoneElse(c, input.meId) : null)

  const open = input.tabs
    .map((tab) => ({
      id: `tab:${tab.key}`,
      title: tabTitle(tab, input.conversations),
      tabKey: tab.key,
      conversationId: tab.conversationId,
      active: tab.key === input.activeKey,
      answering: input.answering.has(tab.key),
      updatedAt: null,
      startedBy: startedBy(input.conversations?.find((c) => c.id === tab.conversationId)),
    }))
    .filter((e) => matches(e.title))

  const recent = (input.conversations ?? [])
    .filter((c) => !openIds.has(c.id))
    .map((c) => ({
      id: `chat:${c.id}`,
      title: c.title ?? 'Untitled chat',
      tabKey: null,
      conversationId: c.id,
      active: false,
      answering: false,
      updatedAt: c.updated_at,
      startedBy: startedBy(c),
    }))
    .filter((e) => matches(e.title))

  return { open, recent }
}
