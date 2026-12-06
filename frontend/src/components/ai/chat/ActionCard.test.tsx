/**
 * The card a proposed change is decided on. What matters: nothing is sent
 * until a button is pressed, Confirm sends exactly this proposal, and once it
 * is decided the buttons are gone.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatAction } from '../../../api/aiChat'
import { useUIStore } from '../../../stores/uiStore'
import { linkedWishId } from '../../../utils/wishLink'

const decide = vi.hoisted(() => ({
  mutate: vi.fn(),
  data: undefined as ChatAction | undefined,
  isPending: false,
  isError: false,
  error: null as unknown,
  variables: undefined as { verdict: string } | undefined,
}))
const notify = vi.hoisted(() => vi.fn())
const onApplied = vi.hoisted(() => ({ fn: undefined as ((a: ChatAction) => void) | undefined }))
vi.mock('../../../api/aiChat', () => ({
  useDecideAction: (_budgetId: string, applied?: (a: ChatAction) => void) => {
    onApplied.fn = applied
    return decide
  },
}))
vi.mock('../../../utils/toastUndo', () => ({ useUndoToast: () => notify }))
const phone = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => phone.value }))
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
  phone.value = false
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
    expect(decide.mutate).toHaveBeenCalledWith({ id: 'a1', verdict: 'confirm' })
  })

  it('cancels this proposal', () => {
    render(<ActionCard budgetId="b1" action={proposal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(decide.mutate).toHaveBeenCalledWith({ id: 'a1', verdict: 'cancel' })
  })

  it('offers an Undo once it has been applied, even if the card has gone', () => {
    // Handed to the mutation rather than run by the card: the answer the
    // card sat in can land and redraw it while the request is out.
    const view = render(<ActionCard budgetId="b1" action={proposal} />)
    view.unmount()
    onApplied.fn?.({ ...proposal, status: 'applied', batch_id: 'batch-9' })
    expect(notify).toHaveBeenCalledWith('Move $40.00', { batch: 'batch-9' })
  })

  it('takes the buttons away when someone else decided it first', () => {
    decide.isError = true
    decide.error = { response: { status: 409, data: { detail: 'This was already applied.' } } }
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText('Already decided by someone else.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('drops an old error once the card shows what happened', () => {
    decide.isError = true
    decide.error = { response: { status: 400, data: { detail: 'That month is closed.' } } }
    render(<ActionCard budgetId="b1" action={{ ...proposal, status: 'applied' }} />)
    expect(screen.getByText('Done')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('cannot be pressed twice while it is being applied', () => {
    decide.isPending = true
    decide.variables = { verdict: 'confirm' }
    render(<ActionCard budgetId="b1" action={proposal} />)
    // Busy rather than disabled: Confirm keeps its name and its focus, shows
    // a spinner, and a second press sends nothing.
    const confirm = screen.getByRole('button', { name: 'Confirm' })
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(confirm)
    expect(decide.mutate).not.toHaveBeenCalled()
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
    decide.error = { response: { status: 400, data: { detail: 'That month is closed.' } } }
    render(<ActionCard budgetId="b1" action={proposal} />)
    expect(screen.getByRole('alert')).toHaveTextContent('That month is closed.')
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
  })
})

/**
 * A wish added from the chat is one more row somewhere on another page. The
 * card that added it is the one place that knows which.
 */
describe('ActionCard, once it has added a wish', () => {
  const wish: ChatAction = {
    ...proposal,
    kind: 'add_wish',
    amount: 350,
    from_name: null,
    to_name: 'Standing desk',
    cooling_days: 14,
  }
  const added: ChatAction = { ...wish, status: 'applied', wish_id: 'w-17' }

  function Where() {
    const { pathname, search } = useLocation()
    return <output aria-label="address">{pathname + search}</output>
  }
  function show(action: ChatAction) {
    return render(
      <MemoryRouter initialEntries={['/budget']}>
        <ActionCard budgetId="b1" action={action} />
        <Where />
      </MemoryRouter>
    )
  }
  const link = () => screen.queryByRole('link', { name: 'See it in the wishlist' })

  it('links to that wish', () => {
    show(added)
    fireEvent.click(link()!)
    const [path, query] = screen.getByLabelText('address').textContent!.split('?')
    expect(path).toBe('/wishlist')
    expect(linkedWishId(new URLSearchParams(query))).toBe('w-17')
  })

  it('has nothing to link to until it is confirmed', () => {
    show(wish)
    expect(link()).toBeNull()
  })

  it('links as soon as Confirm is answered', () => {
    decide.data = added
    show(wish)
    expect(link()).not.toBeNull()
  })

  it('has no link when it was cancelled, or failed', () => {
    show({ ...wish, status: 'cancelled' })
    expect(link()).toBeNull()
    show({ ...wish, status: 'failed', error: 'The wishlist is switched off.' })
    expect(link()).toBeNull()
  })

  it('has no link on a card from before the wish was recorded', () => {
    show({ ...wish, status: 'applied' })
    expect(link()).toBeNull()
    expect(screen.getByText('Done')).toBeInTheDocument()
  })

  it('leaves the chat open beside the wishlist on a desktop', () => {
    useUIStore.setState({ chatPanelOpen: true })
    show(added)
    fireEvent.click(link()!)
    expect(useUIStore.getState().chatPanelOpen).toBe(true)
  })

  it('puts the chat sheet away on a phone, where it covers the page', () => {
    phone.value = true
    useUIStore.setState({ chatPanelOpen: true })
    show(added)
    fireEvent.click(link()!)
    expect(useUIStore.getState().chatPanelOpen).toBe(false)
  })
})
