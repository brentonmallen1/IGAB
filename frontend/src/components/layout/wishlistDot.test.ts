import { describe, expect, it } from 'vitest'
import { WISHLIST_DOT_LABEL, navLabel } from './wishlistDot'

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
