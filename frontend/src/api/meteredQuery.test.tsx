import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.hoisted(() => vi.fn())
vi.mock('./client', () => ({ apiClient: { get, post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

import { useSpendingInsights } from './ai'
import { useSettings } from './settings'
import { useSimpleFINRemoteAccounts } from './simplefin'

/** Every query whose GET spends something outside this app on each fetch. A
 *  hook that reaches such a service and is missing here refetches on focus. */
const METERED: [string, () => unknown][] = [
  // A live bridge request on the day's SimpleFIN quota, shared with Sync All.
  ['useSimpleFINRemoteAccounts', () => useSimpleFINRemoteAccounts('conn-1')],
  // A model generation on the household's Ollama for every fetch.
  ['useSpendingInsights', () => useSpendingInsights('budget-1')],
]

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient()
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

/** Fetch once, let the answer go stale, then leave and come back. */
async function fetchesAfterLeavingAndReturning(useHook: () => unknown): Promise<number> {
  renderHook(useHook, { wrapper })
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000)
  focusManager.setFocused(false)
  focusManager.setFocused(true)
  onlineManager.setOnline(false)
  onlineManager.setOnline(true)
  await new Promise((r) => setTimeout(r, 20))
  return get.mock.calls.length
}

describe('METERED_QUERY', () => {
  beforeEach(() => {
    get.mockReset()
    get.mockResolvedValue({ data: [] })
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date'] })
  })
  afterEach(() => {
    vi.useRealTimers()
    focusManager.setFocused(undefined)
    onlineManager.setOnline(true)
  })

  it.each(METERED)(
    '%s does not spend another request when the window regains focus',
    async (_name, useHook) => {
      // Given a metered query that has fetched once and gone stale
      // When the window loses and regains focus, and the network drops and returns
      // Then nothing is fetched again until someone asks
      expect(await fetchesAfterLeavingAndReturning(useHook)).toBe(1)
    }
  )

  it('leaves queries over our own database refetching on focus', async () => {
    // Given the settings list, which only reads this app's database
    // When the window regains focus after it went stale
    // Then it refetches — the control that shows the focus trigger works here
    expect(await fetchesAfterLeavingAndReturning(useSettings)).toBeGreaterThan(1)
  })
})
