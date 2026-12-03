import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PageReading, PriceSeen, Wish } from '../../../api/wishlist'

const check = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }))
vi.mock('../../../api/wishlist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/wishlist')>()),
  useCheckWishPrice: () => check,
  usePageSnapshotPicture: (_: string, id: string | null) => ({
    data: id ? `blob:${id}` : undefined,
  }),
}))
const onOpen = vi.fn()
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: toasts }))

import { WishPriceSeen } from './WishPriceSeen'

function seen(over: Partial<PriceSeen> = {}): PriceSeen {
  return {
    snapshot_id: 's2',
    price: 349,
    currency: 'USD',
    seen_at: '2027-01-10T12:00:00',
    seen_on: null,
    source: 'check',
    note: null,
    user_id: null,
    has_screenshot: true,
    earlier: {
      snapshot_id: 's1',
      price: 380,
      currency: 'USD',
      seen_at: '2026-12-02T12:00:00',
      seen_on: null,
      source: 'check',
      note: null,
      user_id: null,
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
    seen_on: null,
    note: null,
    user_name: null,
    ...over,
  }
}

beforeEach(() => {
  check.mutateAsync.mockReset()
  toasts.success.mockReset()
  toasts.error.mockReset()
  onOpen.mockReset()
})

describe('WishPriceSeen', () => {
  it('says what the page said, which way it moved, and how often it was read', () => {
    render(<WishPriceSeen wish={wish(seen())} onOpen={onOpen} />)
    expect(screen.getByText('$349.00')).toHaveClass('wish-price__price--below')
    expect(screen.getByText(/Down from \$380\.00/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Price history (3)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Picture of the page/ })).toBeInTheDocument()
  })

  it('before any reading stated a price, offers to add one', async () => {
    render(<WishPriceSeen wish={wish(null)} onOpen={onOpen} />)
    expect(screen.getByText(/No price read from its page yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Picture/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add a price for Oak standing desk' }))
    expect(onOpen).toHaveBeenCalledWith('add')
  })

  // A wish with no link and no price had no way into its price history at
  // all from a card.
  it('a wish with no link and no price still has a way in', async () => {
    render(<WishPriceSeen wish={{ ...wish(null), url: null }} onOpen={onOpen} />)
    expect(screen.getByText(/No price yet/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Check the price/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add a price for Oak standing desk' }))
    expect(onOpen).toHaveBeenCalledWith('add')
  })

  it('shows a hand-entered price on the day chosen', () => {
    const hand = seen({ seen_on: '2027-01-09', source: 'hand', has_screenshot: false })
    render(<WishPriceSeen wish={wish(hand)} onOpen={onOpen} />)
    expect(screen.getByText('seen Jan 9, 2027')).toBeInTheDocument()
  })

  it('checks now and says what it found', async () => {
    check.mutateAsync.mockResolvedValue(reading({ price: 329 }))
    render(<WishPriceSeen wish={wish(seen())} onOpen={onOpen} />)
    await userEvent.click(screen.getByRole('button', { name: /Check the price/ }))
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith('The page says $329.00.'))
    expect(check.mutateAsync).toHaveBeenCalledWith('w1')
  })

  it('says why, in the server’s words, when the page could not be read', async () => {
    check.mutateAsync.mockRejectedValue({
      isAxiosError: true,
      response: { data: { detail: 'Reading links is switched off in System → AI.' } },
    })
    render(<WishPriceSeen wish={wish(null)} onOpen={onOpen} />)
    await userEvent.click(screen.getByRole('button', { name: /Check the price/ }))
    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith('Reading links is switched off in System → AI.')
    )
  })

  // The history lives in the details sheet now, one place for it: the card
  // only opens it there.
  it('opens the price history from History and from the picture', async () => {
    render(<WishPriceSeen wish={wish(seen())} onOpen={onOpen} />)
    await userEvent.click(screen.getByRole('button', { name: 'Price history (3)' }))
    await userEvent.click(screen.getByRole('button', { name: /Picture of the page/ }))
    expect(onOpen.mock.calls).toEqual([['history'], ['history']])
  })

  it('offers no Check now for a wish with no link', () => {
    render(
      <WishPriceSeen
        wish={{ ...wish(seen({ has_screenshot: false })), url: null }}
        onOpen={onOpen}
      />
    )
    expect(screen.queryByRole('button', { name: /Check the price/ })).not.toBeInTheDocument()
    expect(screen.getByText('$349.00')).toBeInTheDocument()
  })
})
