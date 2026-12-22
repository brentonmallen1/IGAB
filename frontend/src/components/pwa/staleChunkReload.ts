import { lazy, type ComponentType } from 'react'

/** When the last stale-chunk reload happened, so a second failure stops. */
export const STALE_CHUNK_RELOAD_KEY = 'igab:stale-chunk-reload'

/** A reload this recent that still failed means the chunk is really gone. */
const RETRY_AFTER_MS = 10_000

/**
 * After a deploy, the open page still names the old build's lazy chunks and
 * the server no longer has them, so the next route change failed until a hard
 * refresh. One reload picks up the new build. A second failure soon after is
 * left to surface instead of reloading forever.
 *
 * Returns whether it reloaded; the caller then cancels Vite's error.
 */
export function reloadForStaleChunk(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  reload: () => void,
  now: number = Date.now()
): boolean {
  const last = Number(storage.getItem(STALE_CHUNK_RELOAD_KEY) ?? 0)
  if (now - last < RETRY_AFTER_MS) return false
  storage.setItem(STALE_CHUNK_RELOAD_KEY, String(now))
  reload()
  return true
}

/**
 * The `vite:preloadError` listener. Once it has started a reload it cancels
 * every later failure too: a route whose stylesheet and script are both gone
 * fires twice, and the second, inside the guard above, would otherwise throw
 * to the error screen while the reload is on its way.
 *
 * Storage is read per event, through a getter, because touching
 * `sessionStorage` throws where it is blocked; then the error surfaces rather
 * than risk a reload loop.
 */
export function staleChunkListener(
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
  reload: () => void,
  now: () => number = Date.now
): (event: Pick<Event, 'preventDefault'>) => void {
  let reloading = false
  return (event) => {
    if (!reloading) {
      try {
        reloading = reloadForStaleChunk(storage(), reload, now())
      } catch {
        // No sessionStorage (private mode).
      }
    }
    if (reloading) event.preventDefault()
  }
}

/**
 * A route page, split into its own chunk: `lazyPage(() => import('./X'), 'X')`.
 *
 * A chunk whose error `staleChunkListener` cancelled resolves to undefined
 * (Vite's preload helper returns nothing once the event is prevented), and
 * that only happens with a reload already started. Reading the page off it
 * threw and flashed the error screen first, so the route waits in its
 * Suspense fallback instead.
 */
export function lazyPage<K extends string, M extends Record<K, ComponentType<object>>>(
  load: () => Promise<M>,
  name: K
) {
  return lazy(() =>
    load().then((m: M | undefined) =>
      // Never settles: the page is about to be replaced.
      m === undefined ? new Promise<never>(() => {}) : { default: m[name] }
    )
  )
}
