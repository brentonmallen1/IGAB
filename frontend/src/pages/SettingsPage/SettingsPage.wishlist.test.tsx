/**
 * The Wishlist switch shows or hides the wishlist, and nothing else; beside
 * it, the household's default cool-off.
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
import { useSetWishlistSettings, useWishlist } from '../../api/wishlist'

vi.mock('../../api/guide', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/guide')>()),
  useGuideOverview: vi.fn(),
  useSetGuidePreferences: vi.fn(),
}))

vi.mock('../../stores/confirmStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../stores/confirmStore')>()),
  confirmAsync: vi.fn(),
}))

vi.mock('../../api/wishlist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/wishlist')>()),
  useWishlist: vi.fn(),
  useSetWishlistSettings: vi.fn(),
}))

const mutate = vi.fn()
const saveSettings = vi.fn()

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
  vi.mocked(useWishlist).mockReturnValue({
    data: { settings: { cooling_days: 30 }, limits: { max_cooling_days: 365 } },
  } as never)
  vi.mocked(useSetWishlistSettings).mockReturnValue({
    mutate: saveSettings,
    isPending: false,
  } as never)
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

describe('the default cool-off', () => {
  function field() {
    return screen.getByRole('textbox', { name: 'Default cool-off' })
  }

  it('shows the stored default and the served limit', () => {
    renderPage()
    expect(field()).toHaveValue('30')
    expect(screen.getByText(/0 to 365/)).toBeInTheDocument()
  })

  it('saves whole days on leaving the field', async () => {
    renderPage()
    await userEvent.clear(field())
    await userEvent.type(field(), '14')
    await userEvent.tab()
    expect(saveSettings).toHaveBeenCalledWith({ cooling_days: 14 })
  })

  it('saves 0 as no wait, a choice and not a fallback', async () => {
    renderPage()
    await userEvent.clear(field())
    await userEvent.type(field(), '0{Enter}')
    expect(saveSettings).toHaveBeenCalledWith({ cooling_days: 0 })
  })

  it.each([
    ['14.5', 'Whole days, 0 to 365.'],
    ['two weeks', 'Whole days, 0 to 365.'],
    ['', 'Whole days, 0 to 365.'],
    ['366', 'At most 365 days.'],
  ])('refuses %j rather than saving a guess', async (typed, says) => {
    renderPage()
    await userEvent.clear(field())
    if (typed) await userEvent.type(field(), typed)
    await userEvent.tab()
    expect(saveSettings).not.toHaveBeenCalled()
    expect(screen.getByText(says)).toBeInTheDocument()
  })

  it('saves nothing when the default is unchanged', async () => {
    renderPage()
    await userEvent.click(field())
    await userEvent.tab()
    expect(saveSettings).not.toHaveBeenCalled()
  })

  it('is not offered while the wishlist is off', () => {
    vi.mocked(useGuideOverview).mockReturnValue(overview(false))
    renderPage()
    expect(screen.queryByRole('textbox', { name: 'Default cool-off' })).toBeNull()
  })
})
