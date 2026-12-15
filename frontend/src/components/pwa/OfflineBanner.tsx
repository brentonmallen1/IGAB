import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, WifiOff } from 'lucide-react'
import { Button } from '../ui'
import { useServerStatus } from '../../hooks/useServerStatus'
import './OfflineBanner.css'

/**
 * Slim strip above the header that says when the app cannot talk to the
 * server: "Connecting…" while the first answer is late, then "Can't reach the
 * server" with Retry. Nothing at all when the server answers, and nothing for
 * a launch that connects within the grace period. It never blocks the page:
 * whatever was already loaded stays on screen under it.
 */
export function OfflineBanner() {
  const queryClient = useQueryClient()
  // Back from unreachable: what is on screen errored or is stale, so fetch it.
  const refetch = useCallback(() => {
    void queryClient.refetchQueries({ type: 'active' })
  }, [queryClient])
  const { status, waited, checking, retry } = useServerStatus(refetch)

  if (status === 'connecting' && waited) {
    return (
      <div className="offline-banner offline-banner--connecting" role="status">
        <Loader2 size={14} aria-hidden className="offline-banner__spinner" />
        <span className="offline-banner__text">Connecting to the server…</span>
      </div>
    )
  }

  if (status !== 'unreachable') return null

  return (
    <div className="offline-banner" role="status">
      <WifiOff size={14} aria-hidden />
      <span className="offline-banner__text">
        Can&apos;t reach the server — changes won&apos;t save
      </span>
      <Button size="sm" busy={checking} onClick={() => void retry()}>
        Retry
      </Button>
    </div>
  )
}
