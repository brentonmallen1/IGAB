import { act, render, screen } from '@testing-library/react'
import { Suspense } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '../common/ErrorBoundary/ErrorBoundary'
import {
  STALE_CHUNK_RELOAD_KEY,
  lazyPage,
  reloadForStaleChunk,
  staleChunkListener,
} from './staleChunkReload'

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
  }
}

function preloadError() {
  return { preventDefault: vi.fn() }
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

describe('staleChunkListener', () => {
  it('cancels the error and reloads once for a stale chunk', () => {
    const reload = vi.fn()
    const onError = staleChunkListener(
      () => memoryStorage(),
      reload,
      () => 50_000
    )
    const event = preloadError()
    onError(event)
    expect(reload).toHaveBeenCalledOnce()
    expect(event.preventDefault).toHaveBeenCalled()
  })

  // A route with a stylesheet and a script both gone fires two events. The
  // second used to fall inside the ten-second guard, went uncancelled, and
  // threw to the error screen while the reload was already on its way.
  it('keeps cancelling every later failure while its reload is pending', () => {
    const reload = vi.fn()
    const storage = memoryStorage()
    let clock = 50_000
    const onError = staleChunkListener(
      () => storage,
      reload,
      () => clock
    )
    onError(preloadError())
    clock += 1_000
    const second = preloadError()
    onError(second)
    expect(second.preventDefault).toHaveBeenCalled()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('lets the error surface when the chunk is still missing after the reload', () => {
    const reload = vi.fn()
    const storage = memoryStorage({ [STALE_CHUNK_RELOAD_KEY]: '50000' })
    const onError = staleChunkListener(
      () => storage,
      reload,
      () => 55_000
    )
    const event = preloadError()
    onError(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('lets the error surface where session storage is blocked', () => {
    const reload = vi.fn()
    const onError = staleChunkListener(() => {
      throw new DOMException('blocked', 'SecurityError')
    }, reload)
    const event = preloadError()
    onError(event)
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})

function Page() {
  return <p>The page</p>
}

async function renderRoute(load: () => Promise<{ Page: typeof Page }>) {
  const Route = lazyPage(load, 'Page')
  render(
    <ErrorBoundary>
      <Suspense fallback={<p>Loading</p>}>
        <Route />
      </Suspense>
    </ErrorBoundary>
  )
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

describe('lazyPage', () => {
  it('renders the named export of the loaded chunk', async () => {
    await renderRoute(() => Promise.resolve({ Page }))
    expect(screen.getByText('The page')).toBeInTheDocument()
  })

  // Once the listener cancels a stale chunk's error, Vite resolves the import
  // to undefined. Reading the page off it threw, and the error screen flashed
  // before the reload replaced it.
  it('waits for the reload instead of showing the error screen when the chunk was cancelled', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderRoute(() => Promise.resolve(undefined as unknown as { Page: typeof Page }))
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument()
    expect(screen.getByText('Loading')).toBeInTheDocument()
  })

  it('still shows the error screen for a chunk that failed outright', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await renderRoute(() =>
      Promise.reject(new Error('Failed to fetch dynamically imported module'))
    )
    expect(screen.getByText('Something went wrong')).toBeInTheDocument()
  })
})
