import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMemory, MemoryList } from '../../../api/aiChat'

const list = vi.hoisted(() => ({ value: undefined as MemoryList | undefined }))
const searched = vi.hoisted(() => ({ last: '' }))
const forget = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
const forgetAll = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }))
const confirm = vi.hoisted(() => vi.fn((_: unknown) => Promise.resolve(true)))
vi.mock('../../../api/aiChat', () => ({
  useMemories: (_budgetId: string, search: string) => {
    searched.last = search
    return { data: list.value, isLoading: false }
  },
  useForgetMemory: () => forget,
  useForgetAllMemories: () => forgetAll,
}))
vi.mock('../../../api/auth', () => ({ useCurrentUser: () => ({ data: { id: 'u-jane' } }) }))
vi.mock('../../../stores/confirmStore', () => ({ confirmAsync: confirm }))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${n.toFixed(2)}`,
    formatDate: (d: string) => d,
  }),
}))

import { MemoryTab } from './MemoryTab'

const memory = (over: Partial<ChatMemory>): ChatMemory => ({
  id: 'm1',
  kind: 'item',
  text: 'Standing desk',
  amount: 350,
  decision: 'waiting',
  note: 'After the move.',
  user_id: 'u-jane',
  user_name: 'Jane Doe',
  created_at: '2026-09-15T10:00:00Z',
  updated_at: '2026-09-15T10:00:00Z',
  ...over,
})

const TRIP = memory({
  id: 'm2',
  kind: 'fact',
  text: 'Trip to Lisbon in June',
  amount: null,
  decision: null,
  note: null,
  user_id: 'u-sam',
  user_name: 'Sam Rivera',
})

beforeEach(() => {
  list.value = { enabled: true, limit: 200, memories: [memory({}), TRIP] }
  forget.mutate.mockReset()
  forgetAll.mutate.mockReset()
  confirm.mockClear()
  confirm.mockResolvedValue(true)
})

describe('MemoryTab', () => {
  it('lists everything kept, worded, with who it came from when it was not you', () => {
    render(<MemoryTab budgetId="b1" />)
    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByText('Considered buying')).toBeInTheDocument()
    expect(within(rows[0]).getByText('Standing desk · $350.00 · chose to wait')).toBeInTheDocument()
    expect(within(rows[0]).getByText('“After the move.”')).toBeInTheDocument()
    expect(within(rows[0]).queryByText(/Jane Doe/)).not.toBeInTheDocument()
    expect(within(rows[1]).getByText('Told the assistant')).toBeInTheDocument()
    expect(within(rows[1]).getByText(/Sam Rivera · 2026-09-15/)).toBeInTheDocument()
  })

  it('forgets one', () => {
    render(<MemoryTab budgetId="b1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Forget Trip to Lisbon in June' }))
    expect(forget.mutate).toHaveBeenCalledWith('m2')
  })

  it('forgets everything only after a confirmation', async () => {
    render(<MemoryTab budgetId="b1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }))
    await waitFor(() => expect(forgetAll.mutate).toHaveBeenCalled())
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }))
    // Its own request, never "forget this one" with the id left out.
    expect(forget.mutate).not.toHaveBeenCalled()
  })

  it('forgets nothing when the confirmation is declined', async () => {
    confirm.mockResolvedValue(false)
    render(<MemoryTab budgetId="b1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Forget everything' }))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(forgetAll.mutate).not.toHaveBeenCalled()
  })

  it('searches on the server', () => {
    render(<MemoryTab budgetId="b1" />)
    fireEvent.change(screen.getByLabelText('Search what the assistant remembers'), {
      target: { value: ' lisbon ' },
    })
    expect(searched.last).toBe('lisbon')
    // Forgetting everything is not offered while only some of it is shown.
    expect(screen.queryByRole('button', { name: 'Forget everything' })).not.toBeInTheDocument()
  })

  it('says how memories come to be here when there are none', () => {
    list.value = { enabled: true, limit: 200, memories: [] }
    render(<MemoryTab budgetId="b1" />)
    expect(screen.getByText(/Nothing kept yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Forget everything' })).not.toBeInTheDocument()
  })

  it('still lists what was kept while memory is switched off, and says it is off', () => {
    list.value = { enabled: false, limit: 200, memories: [TRIP] }
    render(<MemoryTab budgetId="b1" />)
    expect(screen.getByRole('note')).toHaveTextContent('Memory is switched off')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })

  it('links to what was being considered, in a new tab', () => {
    list.value = {
      enabled: true,
      limit: 200,
      memories: [memory({ url: 'https://example.com/desk' })],
    }
    render(<MemoryTab budgetId="b1" />)
    const link = screen.getByRole('link', { name: 'https://example.com/desk' })
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('says when it is holding as much as it keeps', () => {
    list.value = { enabled: true, limit: 2, memories: [memory({}), TRIP] }
    render(<MemoryTab budgetId="b1" />)
    expect(screen.getByText(/This is as much as it keeps \(2\)/)).toBeInTheDocument()
  })
})
