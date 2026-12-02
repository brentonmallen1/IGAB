import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { invalidateAfterAction } from './aiChat'
import { ROOT } from './queryKeys'

describe('invalidateAfterAction', () => {
  function staled() {
    const qc = new QueryClient()
    const spy = vi.spyOn(qc, 'invalidateQueries')
    invalidateAfterAction(qc, 'b1')
    return spy.mock.calls.map(([filter]) => (filter?.queryKey as unknown[])[0])
  }

  it('stales the wishlist, which a wish added from the chat changes', () => {
    // It was missing: the wish was there, and the wishlist page did not show
    // it until the cache happened to expire.
    expect(staled()).toContain(ROOT.wishlist)
  })

  it('stales the grid and the change history, like any money move', () => {
    const roots = staled()
    expect(roots).toContain(ROOT.budgetMonth)
    expect(roots).toContain(ROOT.changes)
  })

  it('is scoped to the budget that changed', () => {
    const qc = new QueryClient()
    const spy = vi.spyOn(qc, 'invalidateQueries')
    invalidateAfterAction(qc, 'b1')
    for (const [filter] of spy.mock.calls) {
      expect((filter?.queryKey as unknown[])[1]).toBe('b1')
    }
  })
})
