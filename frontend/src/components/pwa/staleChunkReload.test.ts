import { describe, expect, it, vi } from 'vitest'
import { STALE_CHUNK_RELOAD_KEY, reloadForStaleChunk } from './staleChunkReload'

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  }
}

describe('reloadForStaleChunk', () => {
  it('reloads once when a chunk from the old build fails to load', () => {
    const storage = memoryStorage()
    const reload = vi.fn()
    expect(reloadForStaleChunk(storage, reload, 50_000)).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
    expect(storage.getItem(STALE_CHUNK_RELOAD_KEY)).toBe('50000')
  })

  it('does not reload again when the chunk is still missing right after a reload', () => {
    const storage = memoryStorage({ [STALE_CHUNK_RELOAD_KEY]: '50000' })
    const reload = vi.fn()
    expect(reloadForStaleChunk(storage, reload, 55_000)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('reloads for a later deploy in the same session', () => {
    const storage = memoryStorage({ [STALE_CHUNK_RELOAD_KEY]: '50000' })
    const reload = vi.fn()
    expect(reloadForStaleChunk(storage, reload, 50_000 + 60 * 60 * 1000)).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
  })
})
