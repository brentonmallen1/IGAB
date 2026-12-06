/**
 * The Wishlist switch shows or hides the wishlist, and nothing else.
 *
 * It used to archive the Wishlist group and return the money in it, behind a
 * preview and a confirmation. The wishlist no longer owns envelopes, so the
 * switch moves no money and asks nothing: it sends the one preference.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SettingsPage } from './SettingsPage'
import { useAppStore } from '../../stores/appStore'
import { useGuideOverview, useSetGuidePreferences } from '../../api/guide'
import { confirmAsync } from '../../stores/confirmStore'

vi.mock('../../api/guide', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/guide')>()),
  useGuideOverview: vi.fn(),
  useSetGuidePreferences: vi.fn(),
}))

vi.mock('../../stores/confirmStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../stores/confirmStore')>()),
  confirmAsync: vi.fn(),
}))

const mutate = vi.fn()

function overview(wishlist: boolean) {
  return {
    data: {
      concepts: [],
      thresholds: {},
      preferences: { personalization: true, checkup: true, wishlist },
      progress: {},
    },
  } as never
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ currentBudgetId: 'b1' })
  vi.mocked(useGuideOverview).mockReturnValue(overview(true))
  vi.mocked(useSetGuidePreferences).mockReturnValue({ mutate, isPending: false } as never)
})

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/settings/guide']}>
        <SettingsPage />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function wishlistSwitch() {
  // By name, so reordering the settings list cannot silently point this at
  // the Checkup toggle.
  return screen.getByRole('switch', { name: 'Wishlist' })
}

describe('the Wishlist switch', () => {
  it('turns it off without asking anything', async () => {
    renderPage()
    await userEvent.click(wishlistSwitch())

    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ wishlist: false }))
    expect(confirmAsync).not.toHaveBeenCalled()
  })

  it('turns it on the same way', async () => {
    vi.mocked(useGuideOverview).mockReturnValue(overview(false))
    renderPage()
    await userEvent.click(wishlistSwitch())

    await waitFor(() => expect(mutate).toHaveBeenCalledWith({ wishlist: true }))
    expect(confirmAsync).not.toHaveBeenCalled()
  })
})
