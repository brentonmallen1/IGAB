import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    tools: [],
    usage: null,
    actions: [],
    memories: [],
    summarising: false,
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
const loadError = vi.hoisted(() => ({ value: null as unknown, refetch: vi.fn() }))
const summarise = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  isError: false,
  error: null as unknown,
}))
vi.mock('../../../api/auth', () => ({
  useCurrentUser: () => ({ data: { id: 'u-jane' } }),
}))
vi.mock('../../../api/aiChat', () => ({
  useConversation: () => ({
    data: conversation.value,
    error: loadError.value,
    refetch: loadError.refetch,
  }),
  useSummariseConversation: () => summarise,
}))
vi.mock('../../../api/ai', () => ({
  useAIStatus: () => ({ data: { enabled: true, chat_model: 'gemma4:test', chat_trust: 'none' } }),
  useOllamaModels: () => ({
    data: [
      { name: 'gemma4:test', size: 1, capabilities: ['tools'], context_length: null },
      { name: 'qwen3:test', size: 1, capabilities: ['tools'], context_length: null },
    ],
  }),
}))

const TAB = { key: 't1', conversationId: null, label: null }

// The store's copy is the one the picker writes to; the prop follows it.
function Live() {
  const tab = useUIStore((s) => s.chatTabs[0])
  return <ChatThread budgetId="b1" tab={tab} active />
}

const threadElement = () => (
  <MemoryRouter>
    <Live />
  </MemoryRouter>
)

function thread() {
  return render(threadElement())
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
  summarise.mutate.mockReset()
  summarise.isPending = false
  summarise.isError = false
  summarise.error = null
  conversation.value = undefined
  loadError.value = null
  loadError.refetch.mockReset()
  useUIStore.setState({
    chatTabs: [{ ...TAB }],
    activeChatTab: 't1',
    chatTabsAnswering: new Set(),
    collapsedAnswers: new Set(),
    foldedChats: new Set(),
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

describe('ChatThread: how full the chat is', () => {
  // The server's reading and its verdict; 860 of 1000 is past its four-fifths.
  const stored = (tokens: number | null) => ({
    id: 'c1',
    title: 't',
    model: null,
    fill: tokens === null ? null : tokens / 1000,
    nearly_full: tokens !== null && tokens >= 800,
    summary: null,
    summarised_through_message_id: null,
    messages: [],
  })

  beforeEach(() => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
  })

  it('has no meter for a chat nothing has measured', () => {
    conversation.value = stored(null)
    thread()
    expect(screen.queryByRole('img', { name: /This chat is/ })).not.toBeInTheDocument()
  })

  it('shows the stored reading, quietly, while there is room', () => {
    conversation.value = stored(180)
    thread()
    expect(screen.getByRole('img', { name: 'This chat is 18% full' })).toBeInTheDocument()
    expect(screen.queryByText(/nearly full/)).not.toBeInTheDocument()
  })

  it('says so once it is nearly full, and offers both ways out', () => {
    conversation.value = stored(860)
    thread()
    expect(screen.getByRole('status')).toHaveTextContent('This chat is nearly full')
    fireEvent.click(screen.getByRole('button', { name: 'Summarise now' }))
    expect(summarise.mutate).toHaveBeenCalledWith('c1')
    fireEvent.click(screen.getByRole('button', { name: 'Start a new chat' }))
    expect(useUIStore.getState().chatTabs).toHaveLength(2)
  })

  it("shows the server's reason when summarising fails", () => {
    conversation.value = stored(860)
    summarise.isError = true
    summarise.error = { response: { data: { detail: 'The model could not summarise this chat.' } } }
    thread()
    expect(screen.getByText('The model could not summarise this chat.')).toBeInTheDocument()
  })

  it('uses the answer that just arrived until it has landed', () => {
    conversation.value = stored(180)
    turn.value = {
      ...turn.value,
      question: 'q',
      usage: { prompt: 500, eval: 40, fill: 0.54, nearlyFull: false },
    }
    thread()
    expect(screen.getByRole('img', { name: 'This chat is 54% full' })).toBeInTheDocument()
    turn.value = { ...turn.value, question: '', usage: null }
  })

  it('on a phone, flags the options button and keeps the meter inside', () => {
    mobile.value = true
    conversation.value = stored(860)
    thread()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Chat options. This chat is nearly full.' }))
    expect(screen.getByRole('img', { name: 'This chat is 86% full' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Summarise now' }))
    expect(summarise.mutate).toHaveBeenCalledWith('c1')
  })
})

describe('ChatThread: where the summary starts', () => {
  it('draws a divider after the last summarised message, and keeps them all', () => {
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
      fill: 0.3,
      nearly_full: false,
      summary: 'They asked about Groceries; it was $84.20 over in November.',
      summarised_through_message_id: 'a1',
      messages: [
        message('u1', 'user', 'first?'),
        message('a1', 'assistant', 'One.'),
        message('u2', 'user', 'second?'),
        message('a2', 'assistant', 'Two.'),
      ],
    }
    thread()
    // Opening a stored chat folds its earlier answers; unfold them to read.
    act(() => useUIStore.setState({ collapsedAnswers: new Set() }))
    const divider = screen.getByRole('separator')
    expect(divider).toHaveTextContent('works from a summary of everything above')
    expect(screen.getByText('first?')).toBeInTheDocument()
    // After the first answer, before the second question.
    const order = (a: Element, b: Element) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
    expect(order(screen.getByText('One.'), divider)).toBeTruthy()
    expect(order(divider, screen.getByText('second?'))).toBeTruthy()

    // What the assistant was left with can be read, on request.
    expect(screen.queryByText(/They asked about Groceries/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText(/They asked about Groceries/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }))
    expect(screen.queryByText(/They asked about Groceries/)).not.toBeInTheDocument()
  })
})

describe('ChatThread: a card folds only when you fold it', () => {
  const answering = (messageId: string | null) => ({
    ...turn.value,
    question: 'why?',
    answer: 'Because two shops posted late.',
    streaming: messageId === null,
    messageId,
  })
  const collapsed = () => [...useUIStore.getState().collapsedAnswers]

  beforeEach(() => {
    useUIStore.setState({ chatTabs: [{ ...TAB }], collapsedAnswers: new Set() })
    conversation.value = undefined
  })
  afterEach(() => {
    turn.value = { ...turn.value, question: '', answer: '', streaming: false, messageId: null }
  })

  it('keeps an answer folded when it lands, under its own message', () => {
    turn.value = answering(null)
    const view = thread()
    fireEvent.click(screen.getByRole('button', { name: /Assistant is answering/ }))
    expect(collapsed()).toEqual([`pending:${TAB.key}`])

    // It used to spring back open here, and leave the stand-in folded.
    turn.value = answering('m1')
    view.rerender(threadElement())
    expect(collapsed()).toEqual(['m1'])
  })

  it('starts the next answer open after one was folded', () => {
    useUIStore.setState({ collapsedAnswers: new Set([`pending:${TAB.key}`]) })
    thread()
    ask('and now?')
    expect(collapsed()).toEqual([])
  })
})

const said = (id: string, role: string, content: string) => ({
  id,
  role,
  content,
  thinking: null,
  thinking_ms: null,
  tool_calls: null,
  grounding: null,
  created_at: '2026-11-28T10:00:00Z',
  ai_call_id: null,
  user_id: 'u-jane',
})

describe('ChatThread: a chat that will not load', () => {
  it('says so, with a way to try again, instead of drawing an empty chat', () => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    loadError.value = { response: { status: 500 } }
    thread()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'This chat could not be loaded. Its messages are still saved.'
    )
    expect(screen.queryByText('Try asking:')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(loadError.refetch).toHaveBeenCalled()
  })
})

describe('ChatThread: the up arrow', () => {
  beforeEach(() => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    conversation.value = {
      id: 'c1',
      title: 't',
      model: null,
      messages: [
        said('u1', 'user', 'first?'),
        said('a1', 'assistant', 'One.'),
        said('u2', 'user', 'second?'),
        said('a2', 'assistant', 'Two.'),
      ],
    }
  })

  const box = () => screen.getByLabelText('Ask a question about your budget')

  it('fills in your previous questions, newest first, and back down to empty', () => {
    thread()
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box()).toHaveValue('second?')
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box()).toHaveValue('first?')
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(box()).toHaveValue('second?')
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(box()).toHaveValue('')
  })

  it('leaves something being typed alone', () => {
    thread()
    fireEvent.change(box(), { target: { value: 'half a' } })
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box()).toHaveValue('half a')
  })
})

describe('ChatThread: earlier answers fold', () => {
  beforeEach(() => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    conversation.value = {
      id: 'c1',
      title: 't',
      model: null,
      messages: [
        said('u1', 'user', 'first?'),
        said('a1', 'assistant', 'One.'),
        said('u2', 'user', 'second?'),
        said('a2', 'assistant', 'Two.'),
      ],
    }
  })

  it('opening a stored chat folds all but its last answer', () => {
    thread()
    const folded = useUIStore.getState().collapsedAnswers
    expect(folded.has('a1')).toBe(true)
    expect(folded.has('a2')).toBe(false)
  })

  it('only once: an answer opened again stays open through a refetch', () => {
    const { rerender } = thread()
    act(() => useUIStore.getState().toggleAnswerCollapsed('a1'))
    // A refetch: a new object with a new message array.
    const stored = conversation.value as { messages: unknown[] }
    conversation.value = { ...stored, messages: [...stored.messages] }
    rerender(threadElement())
    expect(useUIStore.getState().collapsedAnswers.has('a1')).toBe(false)
  })

  it('and through closing and reopening the panel', () => {
    const first = thread()
    act(() => useUIStore.getState().toggleAnswerCollapsed('a1'))
    first.unmount()
    thread()
    expect(useUIStore.getState().collapsedAnswers.has('a1')).toBe(false)
  })

  it('asking again folds every answer before the new one', async () => {
    thread()
    ask('third?')
    await waitFor(() => expect(send).toHaveBeenCalled())
    const folded = useUIStore.getState().collapsedAnswers
    expect(folded.has('a1') && folded.has('a2')).toBe(true)
  })
})

describe('ChatThread: message actions', () => {
  beforeEach(() => {
    useUIStore.setState({ chatTabs: [{ ...TAB, conversationId: 'c1' }] })
    conversation.value = {
      id: 'c1',
      title: 't',
      model: null,
      messages: [
        said('u1', 'user', 'first?'),
        said('a1', 'assistant', 'One.'),
        said('u2', 'user', 'second?'),
        said('a2', 'assistant', 'Two.'),
      ],
    }
  })

  it('Edit puts a question back in the box to change', () => {
    thread()
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit this question' })[0])
    expect(screen.getByLabelText('Ask a question about your budget')).toHaveValue('first?')
    expect(send).not.toHaveBeenCalled()
  })

  it('only the latest answer offers Ask again, and it asks that answer’s question', async () => {
    thread()
    act(() => useUIStore.setState({ collapsedAnswers: new Set() }))
    const again = screen.getAllByRole('button', { name: 'Ask again for a new answer' })
    expect(again).toHaveLength(1)
    fireEvent.click(again[0])
    await waitFor(() => expect(send).toHaveBeenCalled())
    expect(send.mock.calls[0][0]).toBe('second?')
  })

  it('copies a message', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    Object.assign(navigator, { clipboard: { writeText } })
    thread()
    act(() => useUIStore.setState({ collapsedAnswers: new Set() }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy' })[0])
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('first?'))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })
})
