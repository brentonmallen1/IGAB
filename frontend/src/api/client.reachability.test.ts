/**
 * What the API client tells the server-status banner. An unreachable server
 * hangs rather than failing, so a slow request has to start a probe; and a
 * proxy answering 502/503/504 in front of a dead API is not "reachable".
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { apiClient } from './client'
import { NETWORK_EVENT, SLOW_REQUEST_MS } from '../utils/reachability'

function listen() {
  const heard: string[] = []
  const names = Object.values(NETWORK_EVENT)
  const handlers = names.map((name) => {
    const h = () => heard.push(name)
    window.addEventListener(name, h)
    return [name, h] as const
  })
  return {
    heard,
    stop: () => handlers.forEach(([name, h]) => window.removeEventListener(name, h)),
  }
}

const answer =
  (status: number): AxiosAdapter =>
  (config) => {
    const res = { data: null, status, statusText: '', headers: {}, config } as AxiosResponse
    return status < 400
      ? Promise.resolve(res)
      : Promise.reject(new AxiosError('fail', undefined, config, null, res))
  }

let ears: ReturnType<typeof listen>
beforeEach(() => {
  vi.useFakeTimers()
  ears = listen()
})
afterEach(() => {
  ears.stop()
  vi.useRealTimers()
})

describe('apiClient reachability signals', () => {
  it('a request still unanswered after the threshold signals "slow"', async () => {
    // Given a request that never answers
    void apiClient.get('/anywhere', { adapter: () => new Promise(() => {}) })
    // When the threshold passes
    await vi.advanceTimersByTimeAsync(SLOW_REQUEST_MS)
    // Then the client says so, which starts a probe
    expect(ears.heard).toEqual([NETWORK_EVENT.slow])
  })

  it('a request answered in time never signals "slow"', async () => {
    // Given a request that answers at once
    await apiClient.get('/anywhere', { adapter: answer(200) })
    // When the threshold passes
    await vi.advanceTimersByTimeAsync(SLOW_REQUEST_MS * 2)
    // Then only "ok" was heard
    expect(ears.heard).toEqual([NETWORK_EVENT.ok])
  })

  it.each([502, 503, 504])('a proxy %i in front of a dead API signals "error"', async (status) => {
    await apiClient.get('/anywhere', { adapter: answer(status) }).catch(() => {})
    expect(ears.heard).toEqual([NETWORK_EVENT.error])
  })

  it('an error the API itself sends still means it is reachable', async () => {
    // A 404 came from the API process: the server is there
    await apiClient.get('/anywhere', { adapter: answer(404) }).catch(() => {})
    expect(ears.heard).toEqual([NETWORK_EVENT.ok])
  })
})
