import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatThread } from './ChatThread'
import { useUIStore } from '../../../stores/uiStore'

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useMediaQuery', () => ({
  useIsMobile: () => mobile.value,
  useIsTouch: () => mobile.value,
}))

const send = vi.hoisted(() => vi.fn())
const turn = vi.hoisted(() => ({
  value: {
    question: '',
    conversationId: null,
    answer: '',
    thinking: '',
    thinkingMs: null,
    model: null,
    tools: [],
    usage: null,
    grounding: null,
    error: null,
    toolsAvailable: true,
    streaming: false,
    messageId: null,
  } as Record<string, unknown>,
}))
vi.mock('./useChatStream', () => ({
  useChatStream: () => ({ turn: turn.value, send, cancel: vi.fn(), reset: vi.fn() }),
}))

const conversation = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('../../../api/aiChat', () => ({
  useConversation: () => ({ data: conversation.value }),
}))
vi.mock('../../../api/ai', () => ({
  useAIStatus: () => ({ data: { enabled: true, chat_model: 'gemma4:test' } }),
  useOllamaModels: () => ({
    data: [
      { name: 'gemma4:test', size: 1, capabilities: ['tools'], context_length: null },
      { name: 'qwen3:test', size: 1, capabilities: ['tools'], context_length: null },
    ],
  }),
}))

const TAB = { key: 't1', conversationId: null, label: null }

function thread() {
  // The store's copy is the one the picker writes to; the prop follows it.
  function Live() {
    const tab = useUIStore((s) => s.chatTabs[0])
    return <ChatThread budgetId="b1" tab={tab} active />
  }
  return render(
    <MemoryRouter>
      <Live />
    </MemoryRouter>
  )
}

function ask(text = 'Why is Groceries overspent?') {
  fireEvent.change(screen.getByLabelText('Ask a question about your budget'), {
    target: { value: text },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }))
}

beforeEach(() => {
  mobile.value = false
  send.mockReset()
  conversation.value = undefined
  useUIStore.setState({
    chatTabs: [{ ...TAB }],
    activeChatTab: 't1',
    chatTabsAnswering: new Set(),
    collapsedAnswers: new Set(),
  })
})

describe('ChatThread: the model for this chat', () => {
  it('shows the default and sends no model for a chat that never chose', async () => {
    thread()
    expect(screen.getByLabelText('Model for this chat')).toHaveValue('gemma4:test')
    ask()
    await waitFor(() => expect(send).toHaveBeenCalled())
    // Sending the default would pin it: the chat would stop following along.
    expect(send.mock.calls[0][1].model).toBeNull()
  })

  it('sends a pick with the next message, and only this chat has it', async () => {
    useUIStore.setState({
      chatTabs: [{ ...TAB }, { key: 't2', conversationId: null, label: null }],
    })
    thread()
    fireEvent.change(screen.getByLabelText('Model for this chat'), {
      target: { value: 'qwen3:test' },
    })
    ask()
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send.mock.calls[0][1].model).toBe('qwen3:test')
    expect(useUIStore.getState().chatTabs[1].model ?? null).toBeNull()
  })

  it('stops sending it once the chat has it', async () => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1', model: 'qwen3:test' }] })
    conversation.value = { id: 'c1', title: 't', model: 'qwen3:test', messages: [] }
    thread()
    expect(screen.getByLabelText('Model for this chat')).toHaveValue('qwen3:test')
    ask()
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send.mock.calls[0][1].model).toBeNull()
  })

  it("shows a stored chat's own model, not the default", () => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    conversation.value = { id: 'c1', title: 't', model: 'qwen3:test', messages: [] }
    thread()
    expect(screen.getByLabelText('Model for this chat')).toHaveValue('qwen3:test')
  })
})

describe('ChatThread: on a phone', () => {
  beforeEach(() => {
    mobile.value = true
  })

  it('keeps the model and the standing note behind the options button', () => {
    thread()
    expect(screen.queryByLabelText('Model')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Chat options/ }))
    expect(screen.getByLabelText(/^Model/)).toHaveValue('gemma4:test')
    expect(screen.getByText(/It can't move money/)).toBeInTheDocument()
  })

  it('collapses every answer in this chat from there', () => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    const message = (id: string, role: string, content: string) => ({
      id,
      role,
      content,
      thinking: null,
      thinking_ms: null,
      tool_calls: null,
      grounding: null,
      created_at: '2026-11-28T10:00:00Z',
      ai_call_id: null,
    })
    conversation.value = {
      id: 'c1',
      title: 't',
      model: null,
      messages: [
        message('u1', 'user', 'first?'),
        message('a1', 'assistant', 'One. More.'),
        message('u2', 'user', 'second?'),
        message('a2', 'assistant', 'Two. More.'),
      ],
    }
    thread()
    fireEvent.click(screen.getByRole('button', { name: /Chat options/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all answers' }))
    expect([...useUIStore.getState().collapsedAnswers].sort()).toEqual(['a1', 'a2'])
  })
})

describe('ChatThread: telling the chat list it is answering', () => {
  it('marks the tab while an answer arrives and clears it after', () => {
    turn.value = { ...turn.value, question: 'q', streaming: true }
    const { unmount } = thread()
    expect(useUIStore.getState().chatTabsAnswering.has('t1')).toBe(true)
    unmount()
    expect(useUIStore.getState().chatTabsAnswering.has('t1')).toBe(false)
    turn.value = { ...turn.value, question: '', streaming: false }
  })
})
