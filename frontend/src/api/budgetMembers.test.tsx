import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const post = vi.hoisted(() => vi.fn())
const del = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ apiClient: { post, delete: del, get: vi.fn() } }))

import { AccessChangeError, useChangeBudgetAccess } from './budgetMembers'

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

describe('useChangeBudgetAccess', () => {
  beforeEach(() => {
    post.mockReset()
    del.mockReset()
  })

  it('adds, then removes, one request per budget', async () => {
    post.mockResolvedValue({ data: {} })
    del.mockResolvedValue({})
    const { result } = renderHook(() => useChangeBudgetAccess(), { wrapper })
    await result.current.mutateAsync({ userId: 'sam', add: ['a', 'b'], remove: ['c'] })
    expect(post.mock.calls.map((c) => c[0])).toEqual(['/a/members', '/b/members'])
    expect(del).toHaveBeenCalledWith('/c/members/sam')
  })

  // A partial save used to throw the bare request error, so nobody could tell
  // what had already gone through, and a retry re-sent it (409).
  it('stops at the first failure and says what went through', async () => {
    const refused = new Error('409')
    post.mockResolvedValueOnce({ data: {} }).mockRejectedValueOnce(refused)
    const { result } = renderHook(() => useChangeBudgetAccess(), { wrapper })
    const err = await result.current
      .mutateAsync({ userId: 'sam', add: ['a', 'b'], remove: ['c'] })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccessChangeError)
    expect((err as AccessChangeError).done).toEqual(['a'])
    expect((err as AccessChangeError).failed).toBe('b')
    expect((err as AccessChangeError).reason).toBe(refused)
    expect(del).not.toHaveBeenCalled()
  })
})
