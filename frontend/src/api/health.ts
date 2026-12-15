import axios from 'axios'
import { API_BASE_URL } from './client'
import { isReachableStatus, PROBE_TIMEOUT_MS } from '../utils/reachability'

/**
 * Ask the API whether it is there, and give up after PROBE_TIMEOUT_MS.
 *
 * Plain axios, not apiClient: the probe must not trip the client's own
 * reachability signals or its 401 refresh. Any status the API itself sends
 * counts as reachable, so a backend older than this route (404) still does.
 */
export async function probeServer(): Promise<boolean> {
  try {
    const res = await axios.get(`${API_BASE_URL}/health`, {
      timeout: PROBE_TIMEOUT_MS,
      validateStatus: () => true,
    })
    return isReachableStatus(res.status)
  } catch {
    return false
  }
}
