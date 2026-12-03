import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PageReading, PriceSeen, Wish } from '../../../api/wishlist'

const check = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }))
const readings = vi.hoisted(() => ({ value: [] as PageReading[] }))
vi.mock('../../../api/wishlist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/wishlist')>()),
  useCheckWishPrice: () => check,
  useWishReadings: () => ({ data: readings.value, isLoading: false }),
  usePageSnapshotPicture: (_: string, id: string | null) => ({
    data: id ? `blob:${id}` : undefined,
  }),
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: toasts }))

import { WishPriceSeen } from './WishPriceSeen'

function seen(over: Partial<PriceSeen> = {}): PriceSeen {
  return {
    snapshot_id: 's2',
    price: 349,
    currency: 'USD',
    seen_at: '2027-01-10T12:00:00',
    has_screenshot: true,
    earlier: {
      snapshot_id: 's1',
      price: 380,
      currency: 'USD',
      seen_at: '2026-12-02T12:00:00',
      has_screenshot: false,
    },
    readings: 3,
    ...over,
  }
}

function wish(price_seen: PriceSeen | null): Wish {
  return {
    id: 'w1',
    name: 'Oak standing desk',
    url: 'https://shop.example.com/desks/oak',
    cost: 380,
    price_seen,
  } as Wish
}

function reading(over: Partial<PageReading>): PageReading {
  return {
    id: 'r',
    url: 'https://shop.example.com/desks/oak',
    final_url: 'https://shop.example.com/desks/oak',
    title: 'Oak standing desk',
    price: 349,
    currency: 'USD',
    via: 'browser',
    source: 'check',
    has_screenshot: false,
    seen_at: '2027-01-10T12:00:00',
    ...over,
  }
}

beforeEach(() => {
  check.mutateAsync.mockReset()
  toasts.success.mockReset()
  toasts.error.mockReset()
  readings.value = []
})

describe('WishPriceSeen', () => {
  it('says what the page said, which way it moved, and how often it was read', () => {
    render(<WishPriceSeen wish={wish(seen())} />)
    expect(screen.getByText('$349.00')).toHaveClass('wish-price__price--below')
    expect(screen.getByText(/Down from \$380\.00/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'History (3)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Picture of the page/ })).toBeInTheDocument()
  })

  it('before any reading stated a price', () => {
    render(<WishPriceSeen wish={wish(null)} />)
    expect(screen.getByText('No price read from its page yet.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Picture/ })).not.toBeInTheDocument()
  })

  it('checks now and says what it found', async () => {
    check.mutateAsync.mockResolvedValue(reading({ price: 329 }))
    render(<WishPriceSeen wish={wish(seen())} />)
    await userEvent.click(screen.getByRole('button', { name: /Check the price/ }))
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The page says $329.00.'))
    expect(check.mutateAsync).toHaveBeenCalledWith('w1')
  })

  it('says why, in the server’s words, when the page could not be read', async () => {
    check.mutateAsync.mockRejectedValue({
      isAxiosError: true,
      response: { data: { detail: 'Reading links is switched off in System → AI.' } },
    })
    render(<WishPriceSeen wish={wish(null)} />)
    await userEvent.click(screen.getByRole('button', { name: /Check the price/ }))
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith('Reading links is switched off in System → AI.')
    )
  })

  it('lists every reading and shows the picture picked', async () => {
    readings.value = [
      reading({ id: 'r2', has_screenshot: true }),
      reading({ id: 'r1', price: null, via: 'direct', source: 'chat' }),
    ]
    render(<WishPriceSeen wish={wish(seen())} />)
    await userEvent.click(screen.getByRole('button', { name: 'History (3)' }))
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('$349.00BrowserCheck now')
    expect(rows[1]).toHaveTextContent('—DirectChat')
    expect(screen.getByAltText(/as it looked then/)).toHaveAttribute('src', 'blob:r2')
    expect(screen.getByText(/not a price history from anywhere else/)).toBeInTheDocument()
  })
})
