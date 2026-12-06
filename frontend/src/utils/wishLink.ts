/**
 * The address of one wish: the wishlist, with that wish opened in full.
 *
 * One builder and one reader, so whatever links to a wish and the page that
 * answers the link cannot come to disagree about the parameter's name.
 */
const WISH_PARAM = 'wish'

export function wishHref(wishId: string): string {
  return `/wishlist?${WISH_PARAM}=${encodeURIComponent(wishId)}`
}

/** The wish a wishlist address asks for, or null when it asks for none. */
export function linkedWishId(params: URLSearchParams): string | null {
  return params.get(WISH_PARAM) || null
}

/** The same address with no wish asked for; every other parameter kept. */
export function withoutLinkedWish(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params)
  next.delete(WISH_PARAM)
  return next
}
