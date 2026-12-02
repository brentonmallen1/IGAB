/**
 * The card a proposed change is decided on. What matters: nothing is sent
 * until a button is pressed, Confirm sends exactly this proposal, and once it
 * is decided the buttons are gone.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatAction } from '../../../api/aiChat'

const decide = vi.hoisted(() => ({
  mutate: vi.fn(),
  data: undefined as ChatAction | undefined,
  isPending: false,
  isError: false,
  error: null as unknown,
  variables: undefined as { verdict: string } | undefined,
}))
const notify = vi.hoisted(() => vi.fn())
vi.mock('../../../api/aiChat', () => ({ useDecideAction: () => decide }))
vi.mock('../../../utils/toastUndo', () => ({ useUndoToast: () => notify }))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${n.toFixed(2)}`,
    formatMonth: () => 'September 2026',
  }),
}))

import { ActionCard } from './ActionCard'

const proposal: ChatAction = {
  id: 'a1',
  kind: 'move_money',
  status: 'pending',
  auto: false,
  amount: 40,
  month: '2026-09-01',
  from_name: 'Fun Money',
  to_name: 'Groceries',
  previous: null,
  error: null,
  batch_id: null,
}

beforeEach(() => {
  decide.mutate.mockReset()
  decide.data = undefined
  decide.isPending = false
  decide.isError = false
  decide.error = null
  notify.mockReset()
})

describe('ActionCard', () => {
  it('says what would change and sends nothing by being shown', () => {
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.getByRole('group', { name: 'Move $40.00' })).toBeInTheDocument()
    expect(screen.getByText('Fun Money → Groceries · September 2026')).toBeInTheDocument()
    expect(decide.mutate).not.toHaveBeenCalled()
  })

  it('confirms this proposal', () => {
    render(<ActionCard budgetId="b1" action={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(decide.mutate).toHaveBeenCalledWith({ id: 'a1', verdict: 'confirm' }, expect.any(Object))
  })

  it('cancels this proposal', () => {
    render(<ActionCard budgetId="b1" action={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(decide.mutate).toHaveBeenCalledWith({ id: 'a1', verdict: 'cancel' }, expect.any(Object))
  })

  it('offers an Undo once it has been applied', () => {
    decide.mutate.mockImplementation((_vars, opts) =>
      opts.onSuccess({ ...proposal, status: 'applied', batch_id: 'batch-9' })
    )
    render(<ActionCard budgetId="b1" action={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(notify).toHaveBeenCalledWith('Move $40.00', { batch: 'batch-9' })
  })

  it('offers no Undo for a cancel', () => {
    decide.mutate.mockImplementation((_vars, opts) =>
      opts.onSuccess({ ...proposal, status: 'cancelled' })
    )
    render(<ActionCard budgetId="b1" action={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(notify).not.toHaveBeenCalled()
  })

  it('cannot be pressed twice while it is being applied', () => {
    decide.isPending = true
    decide.variables = { verdict: 'confirm' }
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.getByRole('button', { name: 'Applying…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  })

  it.each([
    ['applied', 'Done'],
    ['cancelled', 'Cancelled. Nothing changed.'],
  ])('has no buttons once it is %s', (status, says) => {
    render(<ActionCard budgetId="b1" action={{ ...proposal, status }} />)
    expect(screen.getByText(says)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says so when a setting applied it without asking', () => {
    render(<ActionCard budgetId="b1" action={{ ...proposal, status: 'applied', auto: true }} />)
    expect(screen.getByText('Done without asking, as your settings allow')).toBeInTheDocument()
  })

  it("follows the server's answer over the proposal it was first shown", () => {
    // The answer it sits in may still be arriving, so the transcript cannot
    // be what refreshes it.
    decide.data = { ...proposal, status: 'applied', batch_id: 'b' }
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.getByText('Done')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })

  it("shows the budget's reason and stays live when it is refused", () => {
    decide.isError = true
    decide.error = { response: { data: { detail: 'That month is closed.' } } }
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.getByRole('alert')).toHaveTextContent('That month is closed.')
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
  })
})
