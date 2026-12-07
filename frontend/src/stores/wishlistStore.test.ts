import { beforeEach, describe, expect, it } from 'vitest'
import { PERSIST_KEYS } from './persistKeys'
import { persistedWishlistView, useWishlistStore } from './wishlistStore'

/**
 * "Whose" and "priorities only" were kept per device, though the store's own
 * comment said a page opening already narrowed looks half empty — the reason
 * the search box is not kept. The layout is kept; a narrowing is not.
 */

describe('what the wishlist keeps per device', () => {
  beforeEach(() => localStorage.clear())

  it('keeps the layout and drops the narrowing', () => {
    expect(
      persistedWishlistView({
        segment: 'bought',
        view: 'table',
        cardSize: 'small',
        groupBy: 'none',
        phoneView: 'newest',
        whose: 'u-jane',
        priorityOnly: true,
      } as Parameters<typeof persistedWishlistView>[0])
    ).toEqual({
      segment: 'bought',
      view: 'table',
      cardSize: 'small',
      groupBy: 'none',
      phoneView: 'newest',
    })
  })

  it('a choice made now is not written', () => {
    useWishlistStore.getState().setWhose('u-jane')
    useWishlistStore.getState().setPriorityOnly(true)
    useWishlistStore.getState().setView('table')
    const stored = JSON.parse(localStorage.getItem(PERSIST_KEYS.wishlist)!)
    expect(stored.version).toBe(1)
    expect(stored.state).toEqual(expect.objectContaining({ view: 'table' }))
    expect(stored.state).not.toHaveProperty('whose')
    expect(stored.state).not.toHaveProperty('priorityOnly')
  })

  it('a narrowing stored before version 1 opens as everyone, every item', async () => {
    // Set first: a set writes the stored state.
    useWishlistStore.setState({ whose: 'everyone', priorityOnly: false, view: 'cards' })
    localStorage.setItem(
      PERSIST_KEYS.wishlist,
      JSON.stringify({
        version: 0,
        state: { segment: 'wanted', view: 'table', whose: 'u-jane', priorityOnly: true },
      })
    )
    await useWishlistStore.persist.rehydrate()
    const s = useWishlistStore.getState()
    expect(s.view).toBe('table')
    expect(s.whose).toBe('everyone')
    expect(s.priorityOnly).toBe(false)
    // A field the old state did not have keeps its default.
    expect(s.groupBy).toBe('tag')
  })
})
