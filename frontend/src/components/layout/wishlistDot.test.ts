import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const served = vi.hoisted(() => ({
  preference: undefined as boolean | undefined,
  attention: vi.fn(),
}))
vi.mock('../../api/guide', () => ({
  useGuideOverview: () => ({
    data:
      served.preference === undefined
        ? undefined
        : { preferences: { wishlist: served.preference } },
  }),
}))
vi.mock('../../api/wishlist', () => ({ useWishlistAttention: served.attention }))
vi.mock('../../stores/appStore', () => ({
  useAppStore: (pick: (s: { currentBudgetId: string }) => unknown) =>
    pick({ currentBudgetId: 'b1' }),
}))

import { WISHLIST_DOT_LABEL, navLabel, useWishlistDot, wishlistSwitchedOn } from './wishlistDot'

describe('navLabel', () => {
  it('says what the dot says after the name', () => {
    expect(navLabel('Wishlist', WISHLIST_DOT_LABEL)).toBe(
      'Wishlist, a price you’re watching reached your mark'
    )
  })

  it('is the name alone with no dot', () => {
    expect(navLabel('Wishlist', null)).toBe('Wishlist')
  })
})

// The dot's query had no `enabled`: it asked every few minutes, and on every
// focus, with the wishlist switched off.
describe('the dot and the wishlist switch', () => {
  beforeEach(() => {
    served.attention.mockReset()
    served.attention.mockReturnValue({ data: { dot: true } })
  })

  it('follows the served switch, and is on while the overview loads, like the menu', () => {
    expect(wishlistSwitchedOn(false)).toBe(false)
    expect(wishlistSwitchedOn(true)).toBe(true)
    expect(wishlistSwitchedOn(undefined)).toBe(true)
  })

  it('with the wishlist off, asks nothing and shows no dot already fetched', () => {
    served.preference = false
    const { result } = renderHook(() => useWishlistDot())
    expect(served.attention).toHaveBeenCalledWith('b1', false)
    expect(result.current).toBe(false)
  })

  it('with the wishlist on, asks and shows the served dot', () => {
    served.preference = true
    const { result } = renderHook(() => useWishlistDot())
    expect(served.attention).toHaveBeenCalledWith('b1', true)
    expect(result.current).toBe(true)
  })
})
