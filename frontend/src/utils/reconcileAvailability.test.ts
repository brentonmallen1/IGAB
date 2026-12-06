import { describe, expect, it } from 'vitest'
import { NOTHING_TO_RECONCILE, reconcileAvailability } from './reconcileAvailability'

const reconciled = {
  last_reconciled_at: '2026-11-30T12:00:00Z',
  unreconciled_count: 0,
  bank_drift_is_fault: false,
}

describe('reconcileAvailability', () => {
  it('is unavailable on a reconciled account with nothing left, and says why', () => {
    expect(reconcileAvailability(reconciled)).toEqual({
      available: false,
      reason: NOTHING_TO_RECONCILE,
    })
  })

  it('is available as soon as one row waits', () => {
    expect(reconcileAvailability({ ...reconciled, unreconciled_count: 1 })).toEqual({
      available: true,
    })
  })

  it('is available on an account never reconciled, even with no rows', () => {
    expect(reconcileAvailability({ ...reconciled, last_reconciled_at: null })).toEqual({
      available: true,
    })
  })

  it('stays available on a drift fault, the only door to an adjustment', () => {
    expect(reconcileAvailability({ ...reconciled, bank_drift_is_fault: true })).toEqual({
      available: true,
    })
  })
})
