/**
 * A wishlist write refreshes the Wishlist report too.
 *
 * Every write invalidated only the wishlist's own key, and the report sat
 * under the reports' key with a minute's staleTime: let an item go and the
 * report's "not spent" still read the old figure.
 */
import { act, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./client', () => ({
  apiClient: { patch: vi.fn(() => Promise.resolve({ data: { id: 'poles' } })) },
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { ROOT } from './queryKeys'
import { useUpdateWish } from './wishlist'

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const spy = vi.spyOn(qc, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return { spy, wrapper }
}

describe('a wishlist write', () => {
  it('invalidates the wishlist and the Wishlist report, every range of it', async () => {
    const { spy, wrapper } = setup()
    const { result } = renderHook(() => useUpdateWish('b1'), { wrapper })
    await act(() => result.current.mutateAsync({ id: 'poles', notes: 'Flick locks' }))
    const keys = spy.mock.calls.map(([f]) => f?.queryKey)
    expect(keys).toContainEqual([ROOT.wishlist, 'b1'])
    expect(keys).toContainEqual([ROOT.reports, 'wishlist', 'b1'])
  })
})
