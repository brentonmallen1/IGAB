/**
 * The Spending row as the way into a category's transactions.
 *
 * On a phone the grid's own Activity figure is a sliver of a target, and
 * Dense rows do not draw it at all — the category sheet had no way in.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BalanceBreakdownRows } from './BalanceBreakdownRows'

vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({ formatMoney: (n: number) => `$${n.toFixed(2)}` }),
}))

const totals = { carriedOver: 32.4, assigned: 600, activity: -417.6, available: 214.8 }
const labels = { leftOver: 'Left over', assigned: 'Assigned', activity: 'Spending' }

describe('BalanceBreakdownRows', () => {
  it('draws Spending as plain text when there is no single list behind it', () => {
    render(<BalanceBreakdownRows totals={totals as never} labels={labels} />)
    expect(screen.getByText('Spending')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('makes Spending a button that opens the transactions', async () => {
    const onOpenActivity = vi.fn()
    render(
      <BalanceBreakdownRows
        totals={totals as never}
        labels={labels}
        onOpenActivity={onOpenActivity}
      />
    )
    const row = screen.getByRole('button', { name: 'Spending: view transactions' })
    expect(row).toHaveTextContent('$-417.60')
    await userEvent.click(row)
    expect(onOpenActivity).toHaveBeenCalledTimes(1)
  })

  it('signs money moved out of Assigned with a true minus, not the formatter hyphen', () => {
    render(<BalanceBreakdownRows totals={{ ...totals, assigned: -50 } as never} labels={labels} />)
    expect(screen.getByText('−$50.00')).toBeInTheDocument()
  })
})
