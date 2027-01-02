import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { formatMoneyWithOptions, PRIVACY_MASK } from '../../../utils/money'
import { makeTransaction } from '../../../test-utils/factories'

const formatters = vi.hoisted(() => ({ masked: false }))

vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) =>
      formatters.masked ? `$${PRIVACY_MASK}` : formatMoneyWithOptions(n, 'USD', 'comma_dot'),
    formatDate: (d: string) => d,
  }),
}))
vi.mock('../../../api/transactions', () => ({
  useTransactionSplits: () => ({ data: undefined }),
}))

import { MergePair } from './MergePair'

function draw() {
  const rows = [
    makeTransaction({ id: 'bank', amount: -42 }),
    makeTransaction({ id: 'entered', amount: 18 }),
  ]
  render(
    <MergePair
      rows={[rows[0], rows[1]]}
      labels={['From the bank', 'Entered']}
      preview={undefined}
      refusal={null}
      keep={{}}
      onKeepChange={() => {}}
      payeeMap={new Map()}
      accountMap={new Map()}
      categoryLabels={new Map()}
      accountOnBudget
    />
  )
}

const amountOf = (card: string) => {
  const row = within(screen.getByRole('region', { name: card }))
    .getByText('Amount')
    .closest('.merge-pair__row') as HTMLElement
  return row.querySelector('.merge-pair__value')?.textContent
}

describe('MergePair amounts', () => {
  it('writes each row amount the way the formatter does', () => {
    formatters.masked = false
    draw()
    expect(amountOf('From the bank')).toBe('-$42.00')
    expect(amountOf('Entered')).toBe('$18.00')
  })

  it('gives a masked outflow no sign — its own helper wrote "-$••••"', () => {
    formatters.masked = true
    draw()
    expect(amountOf('From the bank')).toBe(`$${PRIVACY_MASK}`)
    expect(amountOf('Entered')).toBe(`$${PRIVACY_MASK}`)
  })
})
