/** The "vs last month" line under a category's Available breakdown. */
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { formatMoneyWithOptions } from '../../../utils/money'
import type { CategoryBalance } from '../../../types'
import { AvailableBreakdown } from './AvailableBreakdown'

vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot'),
  }),
}))

function balance(assigned: number, activity: number): CategoryBalance {
  return { assigned, activity, available: assigned + activity, credit_overspent: 0 } as never
}

describe('AvailableBreakdown', () => {
  it('signs every move against last month the same way, zero included', () => {
    render(<AvailableBreakdown balances={[balance(100, -60)]} prevBalances={[balance(150, -60)]} />)
    // It wrote "+" itself and let formatMoney's hyphen stand for a fall.
    expect(screen.getByText(/vs last month/).nextSibling).toHaveTextContent(
      '−$50.00 assigned · $0.00 activity · −$50.00 available'
    )
  })
})
