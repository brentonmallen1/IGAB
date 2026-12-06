import { describe, expect, it } from 'vitest'
import { transactionHref } from './transactionHref'

describe('transactionHref', () => {
  it("leads to the row's own account", () => {
    expect(transactionHref({ id: 't-1', account_id: 'a-1' })).toBe('/accounts/a-1?highlight=t-1')
  })

  it('shows a split line as its parent — the peek modal was the only site that did', () => {
    expect(transactionHref({ id: 'line-1', account_id: 'a-1', parent_transaction_id: 't-1' })).toBe(
      '/accounts/a-1?highlight=t-1'
    )
  })

  it('falls back to All transactions only when no account was served', () => {
    // The AI activity list used this address for every row, account or not.
    expect(transactionHref({ id: 't-1', account_id: null })).toBe('/transactions?highlight=t-1')
    expect(transactionHref({ id: 't-1', account_id: undefined })).toBe(
      '/transactions?highlight=t-1'
    )
  })
})
