import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatSwitcher } from './ChatSwitcher'
import { useUIStore } from '../../../stores/uiStore'

const conversations = vi.hoisted(() => ({
  value: [] as { id: string; title: string | null; updated_at: string }[],
}))
vi.mock('../../../api/aiChat', () => ({
  useConversations: () => ({ data: conversations.value }),
}))
vi.mock('../../../api/auth', () => ({
  useCurrentUser: () => ({ data: { id: 'u-jane' } }),
}))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatDate: (d: string) => d }),
}))

function open() {
  render(
    <MemoryRouter>
      <ChatSwitcher budgetId="b1" />
    </MemoryRouter>
  )
  fireEvent.click(screen.getByRole('button', { name: /Groceries|New chat|standing desk/ }))
}

beforeEach(() => {
  conversations.value = [
    { id: 'c1', title: 'Why is Groceries overspent?', updated_at: '2026-11-28T10:00:00Z' },
    { id: 'c2', title: 'Can I afford the standing desk?', updated_at: '2026-11-20T10:00:00Z' },
    { id: 'c3', title: 'Dining Out trend since summer', updated_at: '2026-11-12T10:00:00Z' },
  ]
  useUIStore.setState({
    chatTabs: [
      { key: 'a', conversationId: 'c1', label: null },
      { key: 'b', conversationId: 'c2', label: null },
    ],
    activeChatTab: 'a',
    chatTabsAnswering: new Set(),
  })
})

describe('ChatSwitcher', () => {
  it("names the current chat, closed until it's asked", () => {
    render(
      <MemoryRouter>
        <ChatSwitcher budgetId="b1" />
      </MemoryRouter>
    )
    const current = screen.getByRole('button', { name: 'Why is Groceries overspent?' })
    expect(current).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByLabelText('Search chats')).not.toBeInTheDocument()
  })

  it('lists open chats and earlier ones, each once', () => {
    open()
    expect(screen.getByText('Open now')).toBeInTheDocument()
    expect(screen.getByText('Earlier')).toBeInTheDocument()
    expect(screen.getAllByText('Can I afford the standing desk?')).toHaveLength(1)
    expect(screen.getByText('Dining Out trend since summer')).toBeInTheDocument()
  })

  it('switches to another open chat without closing either', () => {
    open()
    fireEvent.click(screen.getByText('Can I afford the standing desk?'))
    const state = useUIStore.getState()
    expect(state.activeChatTab).toBe('b')
    expect(state.chatTabs).toHaveLength(2)
    expect(screen.queryByLabelText('Search chats')).not.toBeInTheDocument()
  })

  it('opens an earlier chat beside the ones already open', () => {
    open()
    fireEvent.click(screen.getByText('Dining Out trend since summer'))
    const state = useUIStore.getState()
    expect(state.chatTabs.map((t) => t.conversationId)).toEqual(['c1', 'c2', 'c3'])
    expect(state.chatTabs.find((t) => t.key === state.activeChatTab)?.conversationId).toBe('c3')
  })

  it('closes a chat from the list, leaving it in history', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Close Can I afford the standing desk?' }))
    expect(useUIStore.getState().chatTabs.map((t) => t.conversationId)).toEqual(['c1'])
    // Closed, not deleted: it is now listed under Earlier.
    expect(screen.getByText('Can I afford the standing desk?')).toBeInTheDocument()
  })

  it('searches by title', () => {
    open()
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'dining' } })
    expect(screen.queryByText('Open now')).not.toBeInTheDocument()
    expect(screen.getByText('Dining Out trend since summer')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search chats'), { target: { value: 'zzz' } })
    expect(screen.getByText(/No chats match/)).toBeInTheDocument()
  })

  it('says which open chat is answering, in the list and on the closed button', () => {
    useUIStore.setState({ chatTabsAnswering: new Set(['b']) })
    open()
    const row = screen.getByText('Can I afford the standing desk?').closest('button')!
    expect(within(row).getByText('answering')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Another chat is answering' })).toBeInTheDocument()
  })

  it('does not flag the chat you are looking at as "another"', () => {
    useUIStore.setState({ chatTabsAnswering: new Set(['a']) })
    open()
    expect(screen.queryByRole('img', { name: 'Another chat is answering' })).not.toBeInTheDocument()
  })

  it('Escape closes the list and goes no further', () => {
    const outer = vi.fn()
    render(
      <MemoryRouter>
        <div onKeyDown={outer}>
          <ChatSwitcher budgetId="b1" />
        </div>
      </MemoryRouter>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Why is Groceries overspent?' }))
    fireEvent.keyDown(screen.getByLabelText('Search chats'), { key: 'Escape' })
    expect(screen.queryByLabelText('Search chats')).not.toBeInTheDocument()
    expect(outer).not.toHaveBeenCalled()
  })

  it('a press outside closes it', () => {
    open()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByLabelText('Search chats')).not.toBeInTheDocument()
  })
})
