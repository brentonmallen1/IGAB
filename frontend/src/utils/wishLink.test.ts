import { describe, expect, it } from 'vitest'
import { linkedWishId, wishHref, withoutLinkedWish } from './wishLink'

const paramsOf = (href: string) => new URLSearchParams(href.split('?')[1] ?? '')

describe('wishLink', () => {
  it('reads back the wish it was built for', () => {
    expect(linkedWishId(paramsOf(wishHref('w-17')))).toBe('w-17')
  })

  it('points at the wishlist', () => {
    expect(wishHref('w-17').startsWith('/wishlist?')).toBe(true)
  })

  it('asks for no wish on a bare address, or an empty one', () => {
    expect(linkedWishId(paramsOf('/wishlist'))).toBeNull()
    expect(linkedWishId(paramsOf('/wishlist?wish='))).toBeNull()
  })

  it('drops only its own parameter', () => {
    const rest = withoutLinkedWish(paramsOf(`${wishHref('w-17')}&view=table`))
    expect(linkedWishId(rest)).toBeNull()
    expect(rest.get('view')).toBe('table')
  })
})
