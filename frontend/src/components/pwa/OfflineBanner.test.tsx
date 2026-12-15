import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { OfflineBanner } from './OfflineBanner'
import { probeServer } from '../../api/health'
import { NETWORK_EVENT } from '../../utils/reachability'

vi.mock('../../api/health', () => ({ probeServer: vi.fn() }))
const probe = vi.mocked(probeServer)

/** A probe that answers only when the test says so. */
function heldProbe(): (ok: boolean) => void {
  let answer!: (ok: boolean) => void
  probe.mockReturnValueOnce(new Promise<boolean>((r) => (answer = r)))
  return answer
}

function setup() {
  const qc = new QueryClient()
  const refetch = vi.spyOn(qc, 'refetchQueries').mockResolvedValue()
  render(
    <QueryClientProvider client={qc}>
      <OfflineBanner />
    </QueryClientProvider>
  )
  return { refetch }
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const settle = () => act(() => Promise.resolve())
const unreachableText = () => screen.queryByText(/can't reach the server/i)

beforeEach(() => {
  vi.useFakeTimers()
  probe.mockReset()
})
afterEach(() => vi.useRealTimers())

describe('OfflineBanner', () => {
  it('a launch that connects within the grace period shows nothing', async () => {
    // Given a server that answers at once
    probe.mockResolvedValue(true)
    const { refetch } = setup()
    // When time passes
    await advance(5_000)
    // Then no strip ever appeared, and nothing was fetched twice
    expect(screen.queryByRole('status')).toBeNull()
    expect(refetch).not.toHaveBeenCalled()
  })

  it('a late first answer shows "Connecting" only after the grace period', async () => {
    // Given a probe still waiting
    heldProbe()
    setup()
    // When just under a second passes Then nothing shows yet
    await advance(999)
    expect(screen.queryByRole('status')).toBeNull()
    // When the second is up Then the calm connecting strip shows
    await advance(1)
    expect(screen.getByText('Connecting to the server…')).toBeTruthy()
  })

  it('no answer says the server cannot be reached and offers Retry', async () => {
    // Given a server that does not answer (the VPN is off)
    probe.mockResolvedValue(false)
    setup()
    await settle()
    // Then the strip says so, with Retry
    expect(unreachableText()).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('retries on its own and refetches the page when the server comes back', async () => {
    // Given one failed probe, then a server that answers
    probe.mockResolvedValueOnce(false).mockResolvedValue(true)
    const { refetch } = setup()
    await settle()
    expect(unreachableText()).toBeTruthy()
    // When the first backoff (2s) runs out
    await advance(2_000)
    // Then it probed again, the strip is gone, and what is on screen refetches
    expect(probe).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('status')).toBeNull()
    expect(refetch).toHaveBeenCalledWith({ type: 'active' })
  })

  it('Retry probes now instead of waiting for the backoff', async () => {
    // Given an unreachable server
    probe.mockResolvedValueOnce(false).mockResolvedValue(true)
    setup()
    await settle()
    // When Retry is tapped
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    })
    // Then it probed at once and cleared
    expect(probe).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    ['a failed API request', () => window.dispatchEvent(new Event(NETWORK_EVENT.error))],
    ['a slow API request', () => window.dispatchEvent(new Event(NETWORK_EVENT.slow))],
    ['the device coming back online', () => window.dispatchEvent(new Event('online'))],
    ['the app resuming', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('%s starts a probe', async (_label, trigger) => {
    // Given an app that connected
    probe.mockResolvedValue(true)
    setup()
    await settle()
    expect(probe).toHaveBeenCalledTimes(1)
    // When the trigger fires Then it probes again
    await act(async () => trigger())
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('the device going offline says so at once, without waiting for a probe', async () => {
    // Given an app that connected
    probe.mockResolvedValue(true)
    setup()
    await settle()
    // When the device drops its network
    await act(async () => window.dispatchEvent(new Event('offline')))
    // Then the strip shows straight away
    expect(unreachableText()).toBeTruthy()
  })

  it('an API answer while connecting clears the strip without waiting for the probe', async () => {
    // Given a probe that hangs past the grace period
    heldProbe()
    setup()
    await advance(1_000)
    expect(screen.getByText('Connecting to the server…')).toBeTruthy()
    // When any API call gets an answer
    await act(async () => window.dispatchEvent(new Event(NETWORK_EVENT.ok)))
    // Then the strip is gone
    expect(screen.queryByRole('status')).toBeNull()
  })
})
