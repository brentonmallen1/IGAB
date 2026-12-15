/**
 * Can the app reach its server? One small state machine, kept apart from the
 * timers and listeners that drive it (`hooks/useServerStatus.ts`) so every
 * branch is a one-line test.
 *
 * Why this exists: with the VPN off, a request to the server does not fail,
 * it hangs, for a minute or more on iOS. The offline banner used to react
 * only to a failed request, so in the meantime the app just looked half
 * loaded. A short-timeout probe of `/api/v1/health` tells "connecting" from
 * "can't reach" in seconds.
 */

export type ServerStatus = 'connecting' | 'online' | 'unreachable'

export interface Reachability {
  status: ServerStatus
  /** Probes failed in a row; paces the retries. */
  failures: number
  /** A probe is in flight. */
  checking: boolean
  /** "Connecting" has lasted past the grace period, so it is worth showing. */
  waited: boolean
}

/**
 * - `check`: a probe is starting (launch, resume, a slow or failed request).
 * - `reached`: the server answered, a probe or any API call.
 * - `failed`: a probe got no usable answer, or the device went offline.
 * - `waited`: the grace period after "connecting" began has run out.
 */
export type ReachabilityEvent = 'check' | 'reached' | 'failed' | 'waited'

/** A cold start has not heard from the server yet. */
export const INITIAL_REACHABILITY: Reachability = {
  status: 'connecting',
  failures: 0,
  checking: false,
  waited: false,
}

const ONLINE: Reachability = { status: 'online', failures: 0, checking: false, waited: false }

export function nextReachability(state: Reachability, event: ReachabilityEvent): Reachability {
  switch (event) {
    case 'reached':
      // Every API response says this. Same object back, so React skips the
      // render and the banner does not re-render on each one.
      return state.status === 'online' && !state.checking ? state : ONLINE
    case 'failed':
      return { status: 'unreachable', failures: state.failures + 1, checking: false, waited: false }
    case 'check':
      // A retry while unreachable keeps saying so; flipping back to
      // "connecting" on every attempt would flicker the banner.
      return state.status === 'online'
        ? { ...state, status: 'connecting', checking: true, waited: false }
        : { ...state, checking: true }
    case 'waited':
      return state.status === 'connecting' && !state.waited ? { ...state, waited: true } : state
  }
}

/**
 * Whether a response means the API answered. No response at all means no.
 * 502/503/504 come from the proxy in front of a dead API container, so they
 * mean no too. Any other status, a 401 or 404 or 500 included, came from the
 * API itself.
 */
export function isReachableStatus(status: number | undefined): boolean {
  if (status === undefined) return false
  return status !== 502 && status !== 503 && status !== 504
}

const RETRY_DELAYS_MS = [2_000, 5_000, 10_000, 30_000]

/** How long to wait before probing again after `failures` misses in a row. */
export function retryDelayMs(failures: number): number {
  return RETRY_DELAYS_MS[Math.min(Math.max(failures, 1), RETRY_DELAYS_MS.length) - 1]
}

/** A probe that takes longer than this counts as unreachable. */
export const PROBE_TIMEOUT_MS = 4_000
/** A request still unanswered after this starts a probe. */
export const SLOW_REQUEST_MS = 3_000
/** "Connecting" shows only if it lasts this long, so a normal launch shows nothing. */
export const CONNECTING_GRACE_MS = 1_000

/** Window events the API client sends; the server-status hook listens. */
export const NETWORK_EVENT = {
  ok: 'igab:network-ok',
  error: 'igab:network-error',
  slow: 'igab:network-slow',
} as const
