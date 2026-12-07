import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Wish, Wishlist } from '../../api/wishlist'
import { useAppStore } from '../../stores/appStore'
import { useWishlistStore } from '../../stores/wishlistStore'
import { makeWish, makeWishlistFigures } from '../../test-utils/factories'

const query = vi.hoisted(() => ({
  current: {} as { data?: unknown; isLoading: boolean; isError: boolean; refetch: () => void },
}))
const putBack = vi.hoisted(() => ({ mutate: vi.fn() }))
const notify = vi.hoisted(() => vi.fn())
const mobile = vi.hoisted(() => ({ current: false }))

vi.mock('../../api/wishlist', () => ({
  useWishlist: () => query.current,
  usePutBack: () => ({ mutate: putBack.mutate, isPending: false, variables: undefined }),
  useWishPicture: () => ({ data: undefined }),
}))
vi.mock('../../api/auth', () => ({ useCurrentUser: () => ({ data: { id: 'u-jane' } }) }))

// The dialogs have their own tests; here they are stand-ins that show which
// one is open and call back the way the real ones do.
type Cb = () => void
vi.mock('../../components/wishlist/ItemForm', () => ({
  ItemForm: (p: { editing: { name: string } | null; onClose: Cb }) => (
    <div role="dialog" aria-label={p.editing ? `Edit ${p.editing.name}` : 'Add to the wishlist'}>
      <button onClick={p.onClose}>Cancel</button>
    </div>
  ),
}))
vi.mock('../../components/wishlist/ItemDetail', async () => {
  const { useState } = await vi.importActual<typeof import('react')>('react')
  return {
    ItemDetail: (p: {
      wish: { name: string }
      onClose: Cb
      onEdit: Cb
      onBought: Cb
      onLetGo: Cb
    }) => {
      // State seeded at mount, like the real one's edits in progress: it
      // says which item this instance was mounted for.
      const [mountedFor] = useState(p.wish.name)
      return (
        <div role="dialog" aria-label={p.wish.name}>
          <p>Mounted for {mountedFor}</p>
          <button onClick={p.onEdit}>Edit</button>
          <button onClick={p.onBought}>I bought it</button>
          <button onClick={p.onLetGo}>Let it go</button>
          <button onClick={p.onClose}>Close</button>
        </div>
      )
    },
  }
})
vi.mock('../../components/wishlist/BoughtDialog', () => ({
  BoughtDialog: (p: { wish: { name: string }; onClose: Cb; onDone: Cb }) => (
    <div role="dialog" aria-label={`You bought ${p.wish.name}`}>
      <button onClick={p.onClose}>Cancel</button>
      <button onClick={p.onDone}>Mark as bought</button>
    </div>
  ),
}))
vi.mock('../../components/wishlist/LetGoDialog', () => ({
  LetGoDialog: (p: { wish: { name: string }; onClose: Cb }) => (
    <div role="dialog" aria-label={`Let ${p.wish.name} go`}>
      <button onClick={p.onClose}>Keep waiting</button>
    </div>
  ),
}))
vi.mock('../../components/wishlist/TagsDialog', () => ({
  TagsDialog: (p: { onClose: Cb }) => (
    <div role="dialog" aria-label="Wishlist tags">
      <button onClick={p.onClose}>Done</button>
    </div>
  ),
}))
vi.mock('../../api/budgetMembers', () => ({
  useBudgetMembers: () => ({
    data: [
      { user_id: 'u-jane', email: 'jane.doe@example.com', display_name: 'Jane Doe', role: 'owner' },
      {
        user_id: 'u-sam',
        email: 'sam.rivera@example.com',
        display_name: 'Sam Rivera',
        role: 'member',
      },
    ],
  }),
}))
vi.mock('../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${n.toFixed(2)}`,
    formatDate: (d: string) => d,
    formatDayMonth: (d: string) => d.slice(5),
  }),
}))
vi.mock('../../hooks/useMediaQuery', () => ({
  useIsMobile: () => mobile.current,
  useIsTouch: () => false,
  useMediaQuery: () => false,
}))
vi.mock('../../utils/toastUndo', () => ({ useUndoToast: () => notify }))

import { WishlistPage } from './WishlistPage'

const tags = [
  { id: 't-out', name: 'Outdoors', wanted: 2, bought: 0, let_go: 0 },
  { id: 't-home', name: 'Home office', wanted: 1, bought: 0, let_go: 0 },
]

const tent = makeWish({
  id: 'tent',
  name: 'Ultralight tent',
  price: 389,
  is_priority: true,
  tag_ids: ['t-out'],
})
const poles = makeWish({
  id: 'poles',
  name: 'Trekking poles',
  price: 119,
  owner_user_id: 'u-jane',
  tag_ids: ['t-out'],
  wait_reason: 'Borrowing a pair for the first trip.',
})
const desk = makeWish({
  id: 'desk',
  name: 'Standing desk frame',
  vendor: 'Lumen Home',
  price: 540,
  owner_user_id: 'u-sam',
  tag_ids: ['t-home'],
})
const lamp = makeWish({
  id: 'lamp',
  name: 'Desk lamp',
  status: 'bought',
  bought_on: '2026-11-20',
  paid: 45,
  ending: { on: '2026-11-20', days: 44, vs_cooling: 14, waited_out: true },
})
const watch = makeWish({
  id: 'watch',
  name: 'Fitness watch',
  vendor: 'Bytewise',
  status: 'let_go',
  let_go_on: '2026-09-03',
  let_go_reason: 'The phone already counts steps.',
  price: 229,
  ending: { on: '2026-09-03', days: 9, vs_cooling: -21, waited_out: false },
})

function wishlist(items: Wish[], over: Partial<Wishlist> = {}): Wishlist {
  return {
    enabled: true,
    reads_links: true,
    items,
    tags,
    figures: makeWishlistFigures({
      bought_after_cooling: 1,
      bought_count: 1,
      not_spent_total: 229,
      let_go_count: 1,
      let_go_during_cooling: 1,
      // Served: the summary reads it rather than adding the cards up.
      waiting: { count: 3, total: 1048, cooling: 3, past_cooling: 0 },
    }),
    settings: { cooling_days: 30 },
    limits: {} as Wishlist['limits'],
    ...over,
  }
}

function serve(data: Wishlist | undefined, state: { isLoading?: boolean; isError?: boolean } = {}) {
  query.current = {
    data,
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
    refetch: vi.fn(),
  }
}

function open(path = '/wishlist') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WishlistPage />
    </MemoryRouter>
  )
}

/** The headings the cards are grouped under, in order. */
function groupHeadings() {
  return screen.getAllByRole('heading', { level: 2 }).map((h) => h.firstChild?.textContent)
}

beforeEach(() => {
  mobile.current = false
  putBack.mutate.mockReset()
  notify.mockReset()
  localStorage.clear()
  useAppStore.setState({ currentBudgetId: 'b1' })
  useWishlistStore.setState({
    segment: 'wanted',
    view: 'cards',
    groupBy: 'tag',
    whose: 'everyone',
    priorityOnly: false,
    phoneView: 'tag',
  })
  serve(wishlist([tent, poles, desk, lamp, watch]))
})

describe('WishlistPage', () => {
  it('opens on the wanted list, grouped by tag, with the header figures and counts', () => {
    open()
    // One figure per column, each under its title, from the served figures.
    const figures = screen.getByText('Cooling off').closest('dl')!
    expect(figures).toHaveTextContent('Cooling off3of 3 wanted')
    expect(figures).toHaveTextContent('Wanted altogether$1048.00at today’s prices')
    expect(figures).toHaveTextContent('Bought this year11 after the cool-off')
    expect(figures).toHaveTextContent('Not spent this year$229.001 thing let go')
    expect(screen.getByRole('link', { name: 'Report' })).toHaveAttribute(
      'href',
      '/reports?tab=wishlist'
    )
    expect(screen.getByRole('radio', { name: 'Wanted 3' })).toBeChecked()
    expect(groupHeadings()).toEqual(['Home office', 'Outdoors'])
    const outdoors = screen.getByRole('region', { name: /Outdoors/ })
    // The priority leads its group.
    expect(within(outdoors).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent(
      'Ultralight tent'
    )
    expect(within(outdoors).getByText('2 items · $508.00')).toBeInTheDocument()
  })

  it('shows the price now on the card, the table and the group total', () => {
    // Typed at $300, seen at $275: one price everywhere, the typed one
    // only as the trend's "was".
    serve(wishlist([{ ...poles, price: 300, price_now: 275, total_now: 275 }]))
    open()
    const outdoors = screen.getByRole('region', { name: /Outdoors/ })
    expect(within(outdoors).getByText('$275.00')).toBeInTheDocument()
    expect(within(outdoors).getByText('was $300.00')).toBeInTheDocument()
    expect(within(outdoors).getByText('1 item · $275.00')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
    const table = screen.getByRole('table', { name: 'Wanted' })
    expect(within(table).getAllByText('$275.00').length).toBeGreaterThan(0)
    expect(within(table).queryByText('$300.00')).not.toBeInTheDocument()
  })

  it('shows what several cost all together, and what one costs beside it', () => {
    // The total is served (`total_now`); the page never multiplies.
    serve(wishlist([{ ...poles, price: 60, price_now: 59.5, quantity: 2, total_now: 119 }]))
    open()
    const outdoors = screen.getByRole('region', { name: /Outdoors/ })
    expect(within(outdoors).getByText('$119.00')).toBeInTheDocument()
    expect(within(outdoors).getByText('2 × $59.50')).toBeInTheDocument()
    expect(within(outdoors).getByText('1 item · $119.00')).toBeInTheDocument()
  })

  it('switches to Bought and Let go, each with its own table', () => {
    open()
    fireEvent.click(screen.getByRole('radio', { name: 'Bought 1' }))
    expect(screen.getByRole('table', { name: 'Bought' })).toHaveTextContent('Desk lamp')
    expect(screen.getByText('44 days · 14 past')).toBeInTheDocument()
    expect(screen.queryByText('Ultralight tent')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Let go 1' }))
    expect(screen.getByRole('table', { name: 'Let go' })).toHaveTextContent('Fitness watch')
    expect(screen.getByText('after 9 days')).toBeInTheDocument()
  })

  it('groups by whose, and draws one table when asked', () => {
    open()
    fireEvent.change(screen.getByRole('combobox', { name: 'Group by' }), {
      target: { value: 'whose' },
    })
    expect(groupHeadings()).toEqual(['Jane Doe', 'Sam Rivera', 'Household'])

    fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
    const table = screen.getByRole('table', { name: 'Wanted' })
    // One table, each group under a heading row, so the columns line up.
    expect(screen.getAllByRole('table')).toHaveLength(1)
    expect(within(table).getByText('1 item · $389.00')).toBeInTheDocument()
    expect(within(table).getByText('Jane Doe', { selector: 'th' })).toBeInTheDocument()
  })

  it('draws the cards at three sizes, the small ones without the why', () => {
    open()
    expect(screen.getByRole('radio', { name: 'Cards' })).toBeChecked()
    expect(screen.getByText('Borrowing a pair for the first trip.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Small cards' }))
    expect(screen.getByRole('radio', { name: 'Small cards' })).toBeChecked()
    expect(screen.getByText('Trekking poles')).toBeInTheDocument()
    expect(screen.queryByText('Borrowing a pair for the first trip.')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Big cards' }))
    expect(screen.getByText('Borrowing a pair for the first trip.')).toBeInTheDocument()

    // The table keeps the size chosen for when the cards come back.
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
    expect(screen.getByRole('table', { name: 'Wanted' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Big cards' }))
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  it('priority only narrows to the priorities', () => {
    open()
    const flag = screen.getByRole('button', { name: 'Priorities only' })
    fireEvent.click(flag)
    expect(flag).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Ultralight tent')).toBeInTheDocument()
    expect(screen.queryByText('Trekking poles')).not.toBeInTheDocument()
    expect(screen.queryByText('Standing desk frame')).not.toBeInTheDocument()
  })

  it('searches why an item is waiting, and offers to clear a search that finds nothing', () => {
    open()
    const search = screen.getByRole('searchbox', { name: 'Search the wishlist' })
    fireEvent.change(search, { target: { value: 'borrowing' } })
    expect(screen.getByText('Trekking poles')).toBeInTheDocument()
    expect(screen.queryByText('Ultralight tent')).not.toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'guitar' } })
    expect(screen.getByText('Nothing on the list matches.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search and filters' }))
    expect(screen.getByText('Ultralight tent')).toBeInTheDocument()
  })

  it('a list that failed to load never reads as an empty one', () => {
    serve(undefined, { isError: true })
    open()
    expect(screen.getByText('The wishlist did not load')).toBeInTheDocument()
    expect(screen.queryByText(/Nothing on the list/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(query.current.refetch).toHaveBeenCalled()
  })

  it('an empty list says what the list is for', () => {
    serve(wishlist([]))
    open()
    expect(
      screen.getByText(/Nothing on the list\. Something you want goes here/)
    ).toBeInTheDocument()
    expect(screen.queryByText('The wishlist did not load')).not.toBeInTheDocument()
  })

  it('says it is loading while it loads', () => {
    serve(undefined, { isLoading: true })
    open()
    expect(screen.getByRole('status')).toHaveTextContent('Loading the wishlist…')
  })

  it('puts a let-go item back, with an undo toast', () => {
    useWishlistStore.setState({ segment: 'let_go' })
    putBack.mutate.mockImplementation((_id: string, opts: { onSuccess: () => void }) =>
      opts.onSuccess()
    )
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Put it back: Fitness watch' }))
    expect(putBack.mutate).toHaveBeenCalledWith('watch', expect.anything())
    expect(notify).toHaveBeenCalledWith('Fitness watch is back on the list', 'latest')
  })

  it('a link to a let-go item opens the Let go list, with the item open', () => {
    open('/wishlist?wish=watch')
    expect(useWishlistStore.getState().segment).toBe('let_go')
    expect(screen.getByRole('table', { name: 'Let go' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Fitness watch' })).toBeInTheDocument()
  })

  it('a link to an item that is gone opens nothing', () => {
    open('/wishlist?wish=nope')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('an item’s actions swap its dialog for theirs, and Cancel swaps back', () => {
    open('/wishlist?wish=poles')
    const item = () => screen.getByRole('dialog', { name: 'Trekking poles' })
    fireEvent.click(within(item()).getByRole('button', { name: 'I bought it' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    const bought = screen.getByRole('dialog', { name: 'You bought Trekking poles' })
    fireEvent.click(within(bought).getByRole('button', { name: 'Cancel' }))
    fireEvent.click(within(item()).getByRole('button', { name: 'Let it go' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }))
    fireEvent.click(within(item()).getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('dialog', { name: 'Edit Trekking poles' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(item()).toBeInTheDocument()
  })

  // Rendered without a key, a `?wish=` arriving while one item was open
  // swapped items in place: the mark,
  // the notes being typed, the price form and the tab carried over.
  it('another item opened while one is open is a fresh dialog', () => {
    open('/wishlist?wish=poles')
    expect(screen.getByText('Mounted for Trekking poles')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: /Ultralight tent/ }))
    expect(screen.getByRole('dialog', { name: 'Ultralight tent' })).toBeInTheDocument()
    expect(screen.getByText('Mounted for Ultralight tent')).toBeInTheDocument()
  })

  it('marking it bought closes the item', () => {
    open('/wishlist?wish=poles')
    fireEvent.click(screen.getByRole('button', { name: 'I bought it' }))
    fireEvent.click(screen.getByRole('button', { name: 'Mark as bought' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('Add item and Manage tags open their dialogs', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(screen.getByRole('dialog', { name: 'Add to the wishlist' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Manage tags' }))
    expect(screen.getByRole('dialog', { name: 'Wishlist tags' })).toBeInTheDocument()
  })

  it('on a phone, Add item and Tags sit in the header', () => {
    mobile.current = true
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }))
    expect(screen.getByRole('dialog', { name: 'Add to the wishlist' })).toBeInTheDocument()
  })

  it('on a phone, the chips draw one compact list', () => {
    mobile.current = true
    open()
    fireEvent.click(screen.getByRole('radio', { name: 'Newest' }))
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
    expect(screen.getByText('Standing desk frame')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Priority' }))
    expect(screen.getByText('Ultralight tent')).toBeInTheDocument()
    expect(screen.queryByText('Trekking poles')).not.toBeInTheDocument()
  })
})
