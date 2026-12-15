import axios from 'axios'
import { isReachableStatus, NETWORK_EVENT, SLOW_REQUEST_MS } from '../utils/reachability'

// Relative default so the same production build works from any origin
// (Tailscale hostname, LAN reverse proxy, localhost). Dev overrides via
// VITE_API_URL in .env to hit the uvicorn port directly.
const BASE_URL = import.meta.env.VITE_API_URL ?? '/api/v1'

// No default Content-Type — axios derives it from the body: plain objects go
// out as application/json, FormData as multipart with a browser-set boundary.
// A forced JSON default here makes axios serialize FormData *as JSON* (the
// File becomes "{}"), so every upload site had to override it per-call — and
// the one that forgot (snapshots) shipped broken. client.contentType.test.ts
// pins both behaviours.
export const apiClient = axios.create({
  baseURL: BASE_URL,
})

// A request with no answer yet: an unreachable server hangs rather than
// failing, so a slow request is what starts a probe (useServerStatus).
const slowTimers = new WeakMap<object, ReturnType<typeof setTimeout>>()

function settle(config: object | undefined) {
  if (!config) return
  clearTimeout(slowTimers.get(config))
  slowTimers.delete(config)
}

function signal(name: string) {
  window.dispatchEvent(new Event(name))
}

// Attach access token to every request
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('access_token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  settle(config) // a 401 retry reuses its config
  slowTimers.set(
    config,
    setTimeout(() => signal(NETWORK_EVENT.slow), SLOW_REQUEST_MS)
  )
  return config
})

// Auto-refresh on 401; broadcast reachability for the server-status banner
apiClient.interceptors.response.use(
  (res) => {
    settle(res.config)
    signal(NETWORK_EVENT.ok)
    return res
  },
  async (error) => {
    settle(error.config)
    if (error.response) {
      signal(isReachableStatus(error.response.status) ? NETWORK_EVENT.ok : NETWORK_EVENT.error)
    } else if (error.code === 'ERR_NETWORK') {
      signal(NETWORK_EVENT.error)
    }
    const original = error.config
    if (error.response?.status === 401 && !original._retry) {
      original._retry = true
      const refresh = localStorage.getItem('refresh_token')
      if (refresh) {
        const token = await refreshAccessToken()
        if (token) {
          original.headers.Authorization = `Bearer ${token}`
          return apiClient(original)
        }
      }
    }
    return Promise.reject(error)
  }
)

/**
 * Swap the refresh token for a new access token, or sign out.
 *
 * Extracted from the 401 interceptor because the chat stream needs it too:
 * that call goes out through `fetch` rather than axios (axios cannot read a
 * stream), so without this there would be two answers to "how do we
 * authenticate" and only one of them would recover from an expired token.
 *
 * Returns the new token, or null when the session is over — in which case it
 * has already cleared storage and sent the browser to /login.
 */
export async function refreshAccessToken(): Promise<string | null> {
  const refresh = localStorage.getItem('refresh_token')
  if (!refresh) return null
  try {
    const { data } = await axios.post(`${BASE_URL}/auth/refresh`, { refresh_token: refresh })
    localStorage.setItem('access_token', data.access_token)
    return data.access_token as string
  } catch {
    localStorage.removeItem('access_token')
    localStorage.removeItem('refresh_token')
    window.location.href = '/login'
    return null
  }
}

/** The base URL every request goes to, for callers that bypass axios. */
export const API_BASE_URL = BASE_URL

/** How pydantic labels a message raised by a hand-written validator. */
const VALIDATOR_LABEL = 'Value error, '

/** The first message in a 422's list that one of our validators wrote. */
function validatorMessage(items: unknown[]): string | null {
  for (const item of items) {
    const msg = (item as { msg?: unknown } | null)?.msg
    if (typeof msg === 'string' && msg.startsWith(VALIDATOR_LABEL)) {
      return msg.slice(VALIDATOR_LABEL.length) || null
    }
  }
  return null
}

/**
 * Human-readable message from an API error.
 *
 * FastAPI's `detail` is usually a string, but an endpoint that needs to hand
 * the client structured data alongside the message (the duplicate-receipt 409
 * returns the existing transaction id) sends an object instead. Reading
 * `detail` blindly then renders "[object Object]" at the user. Every call site
 * used to do its own unchecked cast; this is the one place that has to know.
 *
 * The third shape is a failed request-body validation: a 422 whose `detail`
 * is a list of `{loc, msg, type}`. Most of those are the schema talking to a
 * programmer ("Field required", "Input should be a valid number") and are
 * right to fall back. One kind is not: a message one of our own validators
 * raised, which pydantic labels "Value error, …". Those were written for the
 * person — "Invalid regular expression: bad escape \\p at position 0" for a
 * match pattern the browser accepts and Python does not — and falling back
 * replaced the one thing the server knew with "Could not save".
 */
export function apiErrorMessage(err: unknown, fallback: string): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  if (typeof detail === 'string' && detail) return detail
  if (Array.isArray(detail)) return validatorMessage(detail) ?? fallback
  if (detail && typeof detail === 'object') {
    const message = (detail as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return fallback
}
