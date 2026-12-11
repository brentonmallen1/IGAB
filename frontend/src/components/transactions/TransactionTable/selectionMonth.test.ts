import { describe, expect, it } from 'vitest'
import { selectionMonth } from './selectionMonth'

describe('selectionMonth — which month bulk categorize reads balances for', () => {
  it('is the month every selected row shares', () => {
    expect(selectionMonth(['2026-11-03', '2026-11-30', '2026-11-01'])).toBe('2026-11-01')
  })

  it('is null across two months: there is no one Available to show', () => {
    expect(selectionMonth(['2026-10-31', '2026-11-01'])).toBeNull()
  })

  it('is null when a selected row is not loaded, so its date is unknown', () => {
    expect(selectionMonth(['2026-11-03', undefined])).toBeNull()
  })

  it('is null with nothing selected', () => {
    expect(selectionMonth([])).toBeNull()
  })
})
