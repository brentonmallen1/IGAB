/**
 * The wishlist sends the browser's date, on every call that needs one.
 *
 * The server cannot work it out — it does not know the caller's timezone, so
 * its own clock is already tomorrow every evening west of UTC. An ending
 * stamped with that date lands on the wrong side of the cool-off ("let go
 * while cooling" is decided by comparing it with `cooling_until`), and the
 * cool-off itself reads a day early.
 *
 * This is the ratchet: the fix lives in one place per call, and a call that
 * quietly stops sending it fails here rather than months later in a report.
 */
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { apiClient } from './client'
import {
  useCreateWish,
  useLetGo,
  useMarkBought,
  usePutBack,
  useSetPriority,
  useSimilarWishes,
  useUpdateWish,
  useWishlist,
  useWishlistAttention,
} from './wishlist'

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  apiClient: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
}))

const ISO = /^\d{4}-\d{2}-\d{2}$/

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

beforeEach(() => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: {} } as never)
  vi.mocked(apiClient.patch).mockResolvedValue({ data: {} } as never)
  vi.mocked(apiClient.post).mockResolvedValue({ data: {} } as never)
  vi.mocked(apiClient.delete).mockResolvedValue({ data: {} } as never)
})

describe('the wishlist client names the day', () => {
  it('reads the list for the browser’s today, in the window asked for', async () => {
    renderHook(() => useWishlist('b1', 'all'), { wrapper })
    await waitFor(() => expect(apiClient.get).toHaveBeenCalled())
    expect(vi.mocked(apiClient.get).mock.calls[0][1]).toMatchObject({
      params: { today: expect.stringMatching(ISO), range: 'all' },
    })
  })

  it('asks for the menu dot on the browser’s today', async () => {
    renderHook(() => useWishlistAttention('b1'), { wrapper })
    await waitFor(() => expect(apiClient.get).toHaveBeenCalled())
    expect(vi.mocked(apiClient.get).mock.calls[0][1]).toMatchObject({
      params: { today: expect.stringMatching(ISO) },
    })
  })

  it('compares similar items on the browser’s today', async () => {
    renderHook(() => useSimilarWishes('b1', { name: 'Tent' }), { wrapper })
    await waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    expect(vi.mocked(apiClient.post).mock.calls[0][2]).toMatchObject({
      params: { today: expect.stringMatching(ISO) },
    })
  })

  it('starts an added item’s cool-off on it', async () => {
    const { result } = renderHook(() => useCreateWish('b1'), { wrapper })
    result.current.mutate({ name: 'Tent' })
    await waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    expect(vi.mocked(apiClient.post).mock.calls[0][1]).toMatchObject({
      name: 'Tent',
      client_today: expect.stringMatching(ISO),
    })
  })

  it('sends it with an edit', async () => {
    const { result } = renderHook(() => useUpdateWish('b1'), { wrapper })
    result.current.mutate({ id: 'w1', cooling_days: 14 })
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalled())
    expect(vi.mocked(apiClient.patch).mock.calls[0][1]).toMatchObject({
      cooling_days: 14,
      client_today: expect.stringMatching(ISO),
    })
  })

  it('lets a caller override it rather than silently winning', async () => {
    const { result } = renderHook(() => useUpdateWish('b1'), { wrapper })
    result.current.mutate({ id: 'w1', name: 'Tent', client_today: '2020-01-01' })
    await waitFor(() => expect(apiClient.patch).toHaveBeenCalled())
    expect(vi.mocked(apiClient.patch).mock.calls[0][1]).toMatchObject({
      client_today: '2020-01-01',
    })
  })

  it.each([
    ['bought', () => useMarkBought('b1'), { id: 'w1', on: '2026-03-02' }, '/b1/wishlist/w1/bought'],
    ['let-go', () => useLetGo('b1'), { id: 'w1', reason: 'Have one' }, '/b1/wishlist/w1/let-go'],
    ['put-back', () => usePutBack('b1'), 'w1', '/b1/wishlist/w1/put-back'],
    ['priority', () => useSetPriority('b1'), { id: 'w1', on: true }, '/b1/wishlist/w1/priority'],
  ] as const)('stamps %s with it', async (_name, hook, vars, url) => {
    const { result } = renderHook(hook as () => { mutate: (v: unknown) => void }, { wrapper })
    result.current.mutate(vars)
    await waitFor(() => expect(apiClient.post).toHaveBeenCalled())
    const [called, body] = vi.mocked(apiClient.post).mock.calls[0]
    expect(called).toBe(url)
    expect(body).toMatchObject({ client_today: expect.stringMatching(ISO) })
  })
})
