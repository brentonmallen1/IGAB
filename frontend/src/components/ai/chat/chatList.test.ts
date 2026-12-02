import { describe, expect, it } from 'vitest'
import type { Conversation } from '../../../api/aiChat'
import { buildChatList, tabTitle } from './chatList'

const chat = (
  id: string,
  title: string | null,
  updated_at = '2026-11-20T10:00:00Z',
  by: { user_id: string | null; user_name: string | null } = {
    user_id: 'u-jane',
    user_name: 'Jane Doe',
  }
): Conversation => ({
  id,
  title,
  ...by,
  created_at: updated_at,
  updated_at,
  message_count: 2,
  model: null,
  context_tokens: null,
  context_window: null,
  nearly_full_at: 0.8,
})

const tab = (key: string, conversationId: string | null = null, label: string | null = null) => ({
  key,
  conversationId,
  label,
})

const none: ReadonlySet<string> = new Set()

describe('tabTitle', () => {
  it("is the server's title once the list has it", () => {
    expect(tabTitle(tab('a', 'c1', 'why is…'), [chat('c1', 'Why is Groceries overspent?')])).toBe(
      'Why is Groceries overspent?'
    )
  })
  it('is the first question until then', () => {
    expect(tabTitle(tab('a', null, 'Why is Groceries overspent?'), [])).toBe(
      'Why is Groceries overspent?'
    )
    expect(tabTitle(tab('a', 'c1', 'first question'), undefined)).toBe('first question')
  })
  it('is a placeholder before either', () => {
    expect(tabTitle(tab('a'), [])).toBe('New chat')
  })
})

describe('buildChatList', () => {
  const conversations = [
    chat('c1', 'Why is Groceries overspent?'),
    chat('c2', 'Can I afford the standing desk?'),
    chat('c3', 'Dining Out trend since summer'),
  ]

  it('lists open chats in tab order and the rest as recent', () => {
    const list = buildChatList({
      tabs: [tab('a', 'c2'), tab('b')],
      activeKey: 'b',
      answering: none,
      conversations,
      query: '',
      meId: 'u-jane',
    })
    expect(list.open.map((e) => e.title)).toEqual(['Can I afford the standing desk?', 'New chat'])
    expect(list.open.map((e) => e.active)).toEqual([false, true])
    expect(list.recent.map((e) => e.conversationId)).toEqual(['c1', 'c3'])
  })

  it('never lists an open chat a second time under recent', () => {
    const list = buildChatList({
      tabs: [tab('a', 'c1'), tab('b', 'c2'), tab('c', 'c3')],
      activeKey: 'a',
      answering: none,
      conversations,
      query: '',
      meId: 'u-jane',
    })
    expect(list.recent).toEqual([])
  })

  it('marks the chats an answer is arriving in, which can be several', () => {
    const list = buildChatList({
      tabs: [tab('a', 'c1'), tab('b', 'c2'), tab('c')],
      activeKey: 'c',
      answering: new Set(['a', 'b']),
      conversations,
      query: '',
      meId: 'u-jane',
    })
    expect(list.open.map((e) => e.answering)).toEqual([true, true, false])
  })

  it('searches both groups by title, ignoring case', () => {
    const list = buildChatList({
      tabs: [tab('a', 'c1'), tab('b', 'c2')],
      activeKey: 'a',
      answering: none,
      conversations,
      query: '  DINING ',
      meId: 'u-jane',
    })
    expect(list.open).toEqual([])
    expect(list.recent.map((e) => e.conversationId)).toEqual(['c3'])
  })

  it('names a stored chat that has no title', () => {
    const list = buildChatList({
      tabs: [tab('a')],
      activeKey: 'a',
      answering: none,
      conversations: [chat('c9', null)],
      query: '',
      meId: 'u-jane',
    })
    expect(list.recent[0].title).toBe('Untitled chat')
  })

  it('works before the conversations have loaded', () => {
    const list = buildChatList({
      tabs: [tab('a', 'c1', 'first question')],
      activeKey: 'a',
      answering: none,
      conversations: undefined,
      query: '',
      meId: 'u-jane',
    })
    expect(list.open[0].title).toBe('first question')
    expect(list.recent).toEqual([])
  })

  describe('whose chat it is', () => {
    const sam = { user_id: 'u-sam', user_name: 'Sam Rivera' }
    const shared = [chat('c1', 'mine'), chat('c2', "Sam's", undefined, sam)]

    it("names who started someone else's chat, open or not", () => {
      const list = buildChatList({
        tabs: [tab('a', 'c2')],
        activeKey: 'a',
        answering: none,
        conversations: [...shared, chat('c3', 'also his', undefined, sam)],
        query: '',
        meId: 'u-jane',
      })
      expect(list.open.map((e) => e.startedBy)).toEqual(['Sam Rivera'])
      expect(list.recent.map((e) => e.startedBy)).toEqual([null, 'Sam Rivera'])
    })

    it('puts no name on anything in a household of one', () => {
      const list = buildChatList({
        tabs: [tab('a', 'c1'), tab('b')],
        activeKey: 'a',
        answering: none,
        conversations: [chat('c1', 'mine'), chat('c4', 'also mine')],
        query: '',
        meId: 'u-jane',
      })
      expect([...list.open, ...list.recent].map((e) => e.startedBy)).toEqual([null, null, null])
    })

    it('lists the same chats to everyone', () => {
      const asSam = buildChatList({
        tabs: [],
        activeKey: null,
        answering: none,
        conversations: shared,
        query: '',
        meId: 'u-sam',
      })
      expect(asSam.recent.map((e) => [e.title, e.startedBy])).toEqual([
        ['mine', 'Jane Doe'],
        ["Sam's", null],
      ])
    })
  })
})
