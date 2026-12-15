import { useCallback, useEffect, useReducer, useRef } from 'react'
import { probeServer } from '../api/health'
import {
  CONNECTING_GRACE_MS,
  INITIAL_REACHABILITY,
  NETWORK_EVENT,
  nextReachability,
  retryDelayMs,
  type Reachability,
} from '../utils/reachability'

/**
 * The wiring for `utils/reachability`: probe on launch, on resume, when the
 * device comes back online, and when the API client reports a slow or failed
 * request. While unreachable, probe again with backoff. `onRecovered` runs
 * when the server comes back after being unreachable, not on an ordinary
 * launch, so a normal start does not fetch everything twice.
 */
export function useServerStatus(onRecovered: () => void): Reachability & { retry: () => void } {
  const [state, dispatch] = useReducer(nextReachability, INITIAL_REACHABILITY)
  const probing = useRef(false)

  const check = useCallback(async () => {
    if (probing.current) return
    probing.current = true
    dispatch('check')
    const ok = await probeServer()
    probing.current = false
    dispatch(ok ? 'reached' : 'failed')
  }, [])

  useEffect(() => {
    const reached = () => dispatch('reached')
    const offline = () => dispatch('failed')
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    const probe = () => void check()
    window.addEventListener(NETWORK_EVENT.ok, reached)
    window.addEventListener(NETWORK_EVENT.error, probe)
    window.addEventListener(NETWORK_EVENT.slow, probe)
    window.addEventListener('online', probe)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', onVisible)
    void check()
    return () => {
      window.removeEventListener(NETWORK_EVENT.ok, reached)
      window.removeEventListener(NETWORK_EVENT.error, probe)
      window.removeEventListener(NETWORK_EVENT.slow, probe)
      window.removeEventListener('online', probe)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [check])

  useEffect(() => {
    if (state.status !== 'connecting') return
    const t = setTimeout(() => dispatch('waited'), CONNECTING_GRACE_MS)
    return () => clearTimeout(t)
  }, [state.status])

  useEffect(() => {
    if (state.status !== 'unreachable' || state.checking) return
    const t = setTimeout(() => void check(), retryDelayMs(state.failures))
    return () => clearTimeout(t)
  }, [state.status, state.checking, state.failures, check])

  const previous = useRef(state.status)
  useEffect(() => {
    if (previous.current === 'unreachable' && state.status === 'online') onRecovered()
    previous.current = state.status
  }, [state.status, onRecovered])

  return { ...state, retry: check }
}
