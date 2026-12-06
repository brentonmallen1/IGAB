import { apiClient } from './client'

/**
 * A file the API serves behind sign-in, as a URL an <img> or a new tab can
 * open. An <img src> cannot send the bearer token, so the bytes are fetched
 * with it and handed over as an object URL — once per `key`, for the life of
 * the tab, because receipts and wishlist pictures are what a screen shows
 * again and again.
 *
 * One cache for both: receipts (`api/attachments.ts`) and wishlist pictures
 * (`api/wishlist.ts`) both used to need this, and a second Map beside the
 * first would have been a second set of rules for when a URL is revoked.
 *
 * `key` names the bytes, not the address: a picture that changes gets a new
 * key (the served `picture_key`), so a cached URL never shows stale bytes.
 * Where the bytes change under the same key (a rotated receipt), `dropBlobUrl`
 * revokes the old URL.
 */
const cache = new Map<string, string>()

export async function fetchBlobUrl(key: string, path: string): Promise<string> {
  const cached = cache.get(key)
  if (cached) return cached
  const response = await apiClient.get<Blob>(path, { responseType: 'blob' })
  const url = URL.createObjectURL(response.data)
  cache.set(key, url)
  return url
}

/** Revoke and forget `key`'s URL: its bytes changed. */
export function dropBlobUrl(key: string): void {
  const url = cache.get(key)
  if (url) {
    URL.revokeObjectURL(url)
    cache.delete(key)
  }
}
