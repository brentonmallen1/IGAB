import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMemory } from '../../../api/aiChat'

const forget = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false, isSuccess: false }))
vi.mock('../../../api/aiChat', () => ({ useForgetMemory: () => forget }))
const me = vi.hoisted(() => ({ id: 'u1' }))
vi.mock('../../../api/auth', () => ({ useCurrentUser: () => ({ data: { id: me.id } }) }))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatMoney: (n: number) => `$${n.toFixed(2)}` }),
}))

import { MemoryNote } from './MemoryNote'

const memory: ChatMemory = {
  id: 'm1',
  kind: 'item',
  text: 'Standing desk',
  amount: 350,
  decision: 'waiting',
  note: 'After the move.',
  user_id: 'u1',
  user_name: 'Jane Doe',
  created_at: null,
  updated_at: null,
}

beforeEach(() => {
  forget.mutate.mockReset()
  forget.isPending = false
  forget.isSuccess = false
  me.id = 'u1'
})

describe('MemoryNote', () => {
  it('says what was kept, with the reason given', () => {
    render(<MemoryNote budgetId="b1" memory={memory} />)
    expect(screen.getByText('Remembered')).toBeInTheDocument()
    expect(screen.getByText(/Standing desk · \$350\.00 · chose to wait/)).toBeInTheDocument()
    expect(screen.getByText(/After the move\./)).toBeInTheDocument()
  })

  it('says whose it was when it was not yours', () => {
    me.id = 'u-someone-else'
    render(<MemoryNote budgetId="b1" memory={memory} />)
    expect(screen.getByText('Remembered for Jane Doe')).toBeInTheDocument()
  })

  it('forgets this memory when asked', () => {
    render(<MemoryNote budgetId="b1" memory={memory} />)
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }))
    expect(forget.mutate).toHaveBeenCalledWith('m1')
  })

  it('cannot be pressed twice while it is forgetting', () => {
    forget.isPending = true
    render(<MemoryNote budgetId="b1" memory={memory} />)
    // Busy rather than disabled: the spinner says it is working, and a
    // second press sends nothing.
    const button = screen.getByRole('button', { name: 'Forget' })
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(forget.mutate).not.toHaveBeenCalled()
  })

  it('says so once it is gone, and offers nothing more', () => {
    forget.isSuccess = true
    render(<MemoryNote budgetId="b1" memory={memory} />)
    expect(screen.getByText('Forgotten.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText(/Standing desk/)).not.toBeInTheDocument()
  })
})
