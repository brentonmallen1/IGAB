import { describe, expect, it } from 'vitest'
import {
  INITIAL_REACHABILITY,
  isReachableStatus,
  nextReachability,
  retryDelayMs,
  type Reachability,
  type ReachabilityEvent,
} from './reachability'

const run = (events: ReachabilityEvent[], from: Reachability = INITIAL_REACHABILITY) =>
  events.reduce(nextReachability, from)

describe('nextReachability', () => {
  it('a cold start is connecting until the server answers', () => {
    // Given a fresh launch, When the first probe starts and the server answers
    // Then it is online
    expect(INITIAL_REACHABILITY.status).toBe('connecting')
    expect(run(['check', 'reached']).status).toBe('online')
  })

  it('a probe that gets no answer makes it unreachable and counts the miss', () => {
    // Given a launch, When two probes fail
    const state = run(['check', 'failed', 'check', 'failed'])
    // Then it is unreachable with two misses, which paces the next retry
    expect(state.status).toBe('unreachable')
    expect(state.failures).toBe(2)
  })

  it('a retry while unreachable keeps saying unreachable, so the banner does not flicker', () => {
    // Given an unreachable server, When a retry probe starts
    const state = run(['failed', 'check'])
    // Then the status holds and only the checking flag moves
    expect(state.status).toBe('unreachable')
    expect(state.checking).toBe(true)
  })

  it('a resumed app that was online goes back to connecting while it checks', () => {
    // Given an online app, When a probe starts on resume
    const state = run(['reached', 'check'])
    // Then it is connecting, but not yet worth showing
    expect(state.status).toBe('connecting')
    expect(state.waited).toBe(false)
  })

  it('connecting is shown only once the grace period has run out', () => {
    // Given connecting, When the grace runs out Then it is worth showing
    expect(run(['check', 'waited']).waited).toBe(true)
    // But a late grace timer after the server answered changes nothing
    const online = run(['reached'])
    expect(nextReachability(online, 'waited')).toBe(online)
  })

  it('an answer while already online returns the same object, so nothing re-renders', () => {
    // Given online, When another API response arrives
    const online = run(['reached'])
    // Then the state is the same reference: React skips the render
    expect(nextReachability(online, 'reached')).toBe(online)
  })

  it('an answer clears the miss count', () => {
    // Given three misses, When the server answers Then the backoff resets
    expect(run(['failed', 'failed', 'failed', 'reached']).failures).toBe(0)
  })
})

describe('isReachableStatus', () => {
  it('no response at all is unreachable', () => {
    expect(isReachableStatus(undefined)).toBe(false)
  })

  it('a proxy in front of a dead API (502, 503, 504) is unreachable', () => {
    expect([502, 503, 504].map(isReachableStatus)).toEqual([false, false, false])
  })

  it('any status the API itself sends is reachable, errors included', () => {
    // A 401 or 404 or 500 means the API process answered
    expect([200, 401, 404, 422, 500].map(isReachableStatus)).toEqual([true, true, true, true, true])
  })
})

describe('retryDelayMs', () => {
  it('backs off with each miss and caps at thirty seconds', () => {
    expect([1, 2, 3, 4, 9].map(retryDelayMs)).toEqual([2_000, 5_000, 10_000, 30_000, 30_000])
  })
})
