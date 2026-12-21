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
