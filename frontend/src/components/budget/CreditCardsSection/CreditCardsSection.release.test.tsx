/**
 * Release: taking money back out of a card's envelope.
 *
 * Offered on any card holding money, not only one with a surplus. Set aside
 * is committed to a bill, but committing it was a decision and so is taking
 * it back — and past the spare it raises what that card has not covered dollar for
 * dollar. The app's job is to say so, not to refuse.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
vi.mock('../../../api/cardDueDismissals', () => ({ useCardDueDismissals: () => ({ data: [] }) }))
vi.mock('../../../hooks/useMarkBillPaid', () => ({
  useMarkBillPaid: () => ({ mark: vi.fn(), isPending: false }),
}))

import { CreditCardsSection } from './CreditCardsSection'
import { releaseAnchors } from './cardRow'
import type { BudgetMonth, CardStatus, Category } from '../../../types'
import { cardStatus } from '../../../test-utils/cardFixture'

const month: { current: BudgetMonth | undefined } = { current: undefined }
const moveMoney = vi.fn(() => Promise.resolve())

const accounts = vi.hoisted(() => ({
  current: [] as { id: string; uncategorized_count: number }[],
}))
vi.mock('../../../hooks/useCategoryAvailable', () => ({
  useCategoryAvailable: () => ({
    balances: new Map(),
    hintOf: () => undefined,
    hintFor: () => undefined,
    readyToAssignHint: undefined,
    readServerBalance: async () => null,
  }),
}))
vi.mock('../../../api/budgets', () => ({
  useBudgetMonth: () => ({ data: month.current }),
  useSetAssignment: () => ({ mutate: vi.fn() }),
  useCardTimeline: () => ({ data: undefined, isPending: false, isError: true }),
  useMoveMoney: () => ({ mutateAsync: moveMoney, isPending: false }),
  useMoveHistory: () => ({ data: [] }),
}))
vi.mock('../../../api/targets', () => ({ useTarget: () => ({ data: null }) }))
vi.mock('../../../api/accounts', () => ({ useAccounts: () => ({ data: accounts.current }) }))
vi.mock('../../../api/liabilities', () => ({ useLiabilities: () => ({ data: [] }) }))
vi.mock('../TargetEditor', () => ({ TargetEditor: () => null }))
vi.mock('../TransactionsPeekModal/TransactionsPeekModal', () => ({
  TransactionsPeekModal: () => null,
}))
vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => true }))

const envelope = { id: 'c1', name: 'Sapphire Visa', is_assignable: true } as Category
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: [{ id: 'c1', name: 'Sapphire Visa', is_assignable: true }] }),
  useCategoryGroups: () => ({ data: [] }),
}))
vi.mock('../../../stores/uiStore', () => ({
  useUIStore: (sel: (s: unknown) => unknown) =>
    sel({ creditCardsCollapsed: false, toggleCreditCardsCollapsed: vi.fn() }),
}))

function card(over: Partial<CardStatus> = {}): CardStatus {
  return cardStatus({
    balance: -1500,
    set_aside: 7400,
    assigned: 5900,
    reserved: 1500,
    set_aside_state: 'surplus',
    ...over,
  })
}

const money = (n: number) => `$${n.toFixed(2)}`

function show(c: CardStatus) {
  month.current = { cards: [c], category_balances: [] } as unknown as BudgetMonth
  render(<CreditCardsSection budgetId="b1" month="2026-08-01" />)
}

beforeEach(() => {
  moveMoney.mockClear()
})

describe('releaseAnchors', () => {
  it('opens at the spare, not at everything the card is holding', () => {
    // The default offer is the part no debt needs. Taking the whole reserve
    // is allowed and is a different decision.
    expect(releaseAnchors(card(), money).prefill).toBe(5900)
    expect(releaseAnchors(card(), money).ceiling).toBe(7400)
  })

  it('proposes nothing on a card with no spare, but still lets it out', () => {
    // Not a surplus-only tool: a card paying its bill in full has no spare,
    // and needing that cash elsewhere this month is exactly when someone
    // reaches for it. But the form used to open PREFILLED with the whole
    // reserve — proposing to empty an envelope that exactly covered its bill.
    // The person types what they need; the ceiling is what is there.
    const tight = card({
      set_aside: 300,
      balance: -300,
      over_reserved: 0,
      set_aside_state: 'funded',
    })
    const anchors = releaseAnchors(tight, money)
    expect(anchors.prefill).toBe(0)
    expect(anchors.ceiling).toBe(300)
  })

  it('the ceiling is what the envelope holds — never below zero', () => {
    // Below zero there is no money, only a deficit the row must then explain
    // as `moved_out`. Releasing $500 from an envelope holding $100 used to go
    // through and read "you have paid $400 more … the money has already left
    // your account" about money sitting in Ready to Assign.
    expect(releaseAnchors(card({ set_aside: 100, set_aside_state: 'funded' }), money).ceiling).toBe(
      100
    )
    expect(
      releaseAnchors(card({ set_aside: -50, set_aside_state: 'paid_ahead' }), money).ceiling
    ).toBe(0)
  })

  it('states the consequence past the spare, and caps at what is held', () => {
    const lines = releaseAnchors(card(), money).lines.join(' ')
    expect(lines).toContain('$5900.00 is spare')
    expect(lines).toMatch(/debt not covered/)
    expect(lines).toMatch(/That is allowed/)
  })

  it('does not pretend a card with nothing spare has something spare', () => {
    const tight = card({
      set_aside: 300,
      balance: -300,
      over_reserved: 0,
      set_aside_state: 'funded',
    })
    expect(releaseAnchors(tight, money).lines.join(' ')).toContain('none of it is spare')
  })
})

/** Release lives in the opened card, beside its other actions. */
async function openCard() {
  await userEvent.click(screen.getByRole('button', { name: /^Sapphire Visa/ }))
}

describe('the Release door', () => {
  it('is there on a card holding money with no surplus', async () => {
    show(card({ set_aside: 300, balance: -300, over_reserved: 0, set_aside_state: 'funded' }))
    await openCard()
    expect(
      screen.getByRole('button', { name: 'Release money from Sapphire Visa' })
    ).toHaveTextContent('Release')
  })

  it('is not offered on a card holding nothing', async () => {
    show(card({ set_aside: 0, balance: -300, over_reserved: 0, set_aside_state: 'funded' }))
    await openCard()
    expect(screen.queryByLabelText('Release money from Sapphire Visa')).not.toBeInTheDocument()
  })

  it('opens prefilled with the spare, and the amount is editable', async () => {
    show(card())
    await openCard()
    await userEvent.click(screen.getByLabelText('Release money from Sapphire Visa'))
    const amount = screen.getByLabelText('Amount') as HTMLInputElement
    expect(amount.value).toBe('5900.00')
    await userEvent.clear(amount)
    await userEvent.type(amount, '7400')
    expect(amount.value).toBe('7400')
  })

  it('says what crossing the spare costs, before anybody crosses it', async () => {
    show(card())
    await openCard()
    await userEvent.click(screen.getByLabelText('Release money from Sapphire Visa'))
    expect(
      screen.getByText(/every dollar you take out is a dollar of this card's debt not covered/)
    ).toBeInTheDocument()
  })

  it('moves money out of the card envelope to Ready to Assign', async () => {
    show(card())
    await openCard()
    await userEvent.click(screen.getByLabelText('Release money from Sapphire Visa'))
    await userEvent.click(screen.getByRole('button', { name: 'Move Money' }))
    expect(moveMoney).toHaveBeenCalledWith({
      from_category_id: envelope.id,
      to_category_id: null,
      amount: 5900,
      month: '2026-08-01',
    })
  })

  it('refuses to take more than the envelope holds, and says why', async () => {
    // set_aside 7400, balance -1500: 5900 is spare, and the ceiling is the
    // whole 7400. One dollar more and the envelope would be below zero — a
    // deficit the row would then have to explain as `moved_out`.
    show(card())
    await openCard()
    await userEvent.click(screen.getByLabelText('Release money from Sapphire Visa'))
    const box = screen.getByRole('textbox')
    await userEvent.clear(box)
    await userEvent.type(box, '7401')
    await userEvent.click(screen.getByRole('button', { name: 'Move Money' }))
    expect(moveMoney).not.toHaveBeenCalled()
    expect(screen.getByText(/holds \$7,400\.00/)).toBeInTheDocument()
    expect(screen.getByText(/below zero/)).toBeInTheDocument()
  })
})
