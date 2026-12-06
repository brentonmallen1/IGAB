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
  { id: 't-out', name: 'Outdoors', item_count: 2 },
  { id: 't-home', name: 'Home office', item_count: 1 },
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
    items,
    tags,
    figures: makeWishlistFigures({
      bought_after_cooling: 1,
      bought_count: 1,
      not_spent_total: 229,
      let_go_count: 1,
      let_go_during_cooling: 1,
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
  it('opens on the wanted list, grouped by tag, with the summary and counts', () => {
    open()
    expect(
      screen.getByText('3 things you want · 3 still cooling off · $1048.00 altogether')
    ).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Wanted 3' })).toBeChecked()
    expect(groupHeadings()).toEqual(['Home office', 'Outdoors'])
    const outdoors = screen.getByRole('region', { name: /Outdoors/ })
    // The priority leads its group.
    expect(within(outdoors).getAllByRole('heading', { level: 3 })[0]).toHaveTextContent(
      'Ultralight tent'
    )
    expect(within(outdoors).getByText('2 items · $508.00')).toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('radio', { name: 'Whose' }))
    expect(groupHeadings()).toEqual(['Jane Doe', 'Sam Rivera', 'Household'])

    fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
    const table = screen.getByRole('table', { name: 'Wanted' })
    // One table, each group under a heading row, so the columns line up.
    expect(screen.getAllByRole('table')).toHaveLength(1)
    expect(within(table).getByText('1 item · $389.00')).toBeInTheDocument()
    expect(within(table).getByText('Jane Doe', { selector: 'th' })).toBeInTheDocument()
  })

  it('priority only narrows to the priorities', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Priority only' }))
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

  it('a link to a let-go item opens the Let go list', () => {
    open('/wishlist?wish=watch')
    expect(useWishlistStore.getState().segment).toBe('let_go')
    expect(screen.getByRole('table', { name: 'Let go' })).toBeInTheDocument()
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
