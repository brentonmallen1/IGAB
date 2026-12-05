import { describe, expect, it } from 'vitest'
import { CLEARED_CELL, clearedCellState } from './clearedCell'

describe('clearedCellState', () => {
  it.each([
    ['reconciled', false, 'reconciled'],
    ['pending', false, 'pending'],
    ['cleared', false, 'cleared'],
    ['uncleared', false, 'uncleared'],
    // The row the two old drawings contradicted each other about.
    ['uncleared', true, 'bank_pending'],
  ] as const)('%s, bank_pending %s reads %s', (cleared, bank_pending, expected) => {
    expect(clearedCellState({ cleared, bank_pending })).toBe(expected)
  })

  it('never lets the served flag outrank a value the bank or a reconcile wrote', () => {
    // The server only serves it true on an uncleared row; a stale cache row
    // that says otherwise must still read as what `cleared` says.
    expect(clearedCellState({ cleared: 'reconciled', bank_pending: true })).toBe('reconciled')
    expect(clearedCellState({ cleared: 'pending', bank_pending: true })).toBe('pending')
  })
})

describe('CLEARED_CELL', () => {
  it('says a bank-pending row clears by itself', () => {
    expect(CLEARED_CELL.bank_pending.tooltip).toMatch(/clears by itself when the charge posts/)
  })

  it('does not tell a bank-pending row it is unconfirmed and unmatched', () => {
    expect(CLEARED_CELL.bank_pending.tooltip).not.toMatch(/not yet confirmed/)
  })
})
