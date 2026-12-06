import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WishlistPanel } from './WishlistPanel'
import { useAppStore } from '../../../stores/appStore'
import { wishHref } from '../../../utils/wishLink'
import { useGuideStore } from '../../../stores/guideStore'
import { useGuideOverview } from '../../../api/guide'
import * as wishlistApi from '../../../api/wishlist'
import type { Wish, Wishlist, WishlistProject } from '../../../api/wishlist'

const members = vi.hoisted(() => ({ value: [] as unknown[] }))
vi.mock('../../../api/budgetMembers', () => ({
  useBudgetMembers: () => ({ data: members.value }),
}))
const confirmAsync = vi.fn()
const notify = vi.fn()
vi.mock('../../../stores/confirmStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../stores/confirmStore')>()),
  confirmAsync: (...args: unknown[]) => confirmAsync(...args),
}))
vi.mock('../../../utils/toastUndo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../utils/toastUndo')>()),
  useUndoToast: () => notify,
}))
vi.mock('../../../api/guide', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/guide')>()),
  useGuideOverview: vi.fn(),
}))
vi.mock('../../../api/wishlist', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/wishlist')>()
  const mutation = () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false })
  return {
    ...actual,
    useWishlist: vi.fn(),
    useUpdateWish: vi.fn(mutation),
    useDeleteWish: vi.fn(mutation),
    useReorderWishes: vi.fn(mutation),
    useDeleteProject: vi.fn(mutation),
    useSetWishlistSettings: vi.fn(mutation),
    useWishReadings: vi.fn(() => ({ data: [], isLoading: false })),
    useCheckWishPrice: vi.fn(mutation),
    useAddWishPrice: vi.fn(mutation),
    useRemoveWishPrice: vi.fn(mutation),
  }
})

function wish(over: Partial<Wish>): Wish {
  return {
    id: over.name ?? 'w',
    project_id: null,
    owner_user_id: null,
    price_seen: null,
    name: 'Bike',
    url: null,
    notes: null,
    wait_reason: null,
    cost: 1800,
    priority: 0,
    is_priority: false,
    status: 'open',
    funding: {
      mode: 'own',
      category_id: 'c',
      category_name: 'Bike',
      inherited: false,
      owns_envelope: true,
      target_date: null,
    },
    cooling_until: null,
    cooling: false,
    last_affirmed_at: null,
    affirmed_on: null,
    review_due: false,
    done_at: null,
    dropped_at: null,
    settlement: null,
    added_on: '2026-08-01',
    created_at: '2026-08-01T00:00:00Z',
    reach: { state: 'months', months: 8, date: '2027-04-26', ahead_cost: 0, progress: 0.3 },
    ...over,
  }
}

function payload(over: Partial<Wishlist>): Wishlist {
  return {
    enabled: true,
    items: [],
    history: [],
    projects: [],
    still_wanted: { count: 2, of: 5, months: 3 },
    review_due_count: 0,
    settings: { cooling_days: 30, review_after_days: 90 },
    priority_limit: 3,
    max_cooling_days: 365,
    max_wait_reason: 500,
    max_price_note: 120,
    min_review_days: 7,
    max_review_days: 365,
    drains: { month: '2026-08-01', total: 0, moves: [] },
    ...over,
  }
}

function renderPanel(at = '/wishlist') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[at]}>
        <WishlistPanel />
        <Address />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="address">{pathname + search}</output>
}

beforeEach(() => {
  confirmAsync.mockReset()
  confirmAsync.mockResolvedValue(true)
  notify.mockReset()
  members.value = []
  useAppStore.setState({ currentBudgetId: 'b1' })
  // The store is module-shared across this file: a test that collapses the
  // hero or switches the view would otherwise leak into the next.
  useGuideStore.setState({
    wishlistView: 'flat',
    wishTableColumns: null,
    wishlistSort: 'reach',
    wishlistHeroCollapsed: false,
    collapsedWishProjects: [],
  })
  vi.mocked(useGuideOverview).mockReturnValue({
    data: {
      concepts: [],
      thresholds: {},
      preferences: { personalization: true, checkup: true, wishlist: true },
      progress: {},
    },
  } as never)
})

describe('WishlistPanel', () => {
  it('shows the served counts, not recomputed ones', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({})] }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText('Added over 3 months ago and still wanted: 2 of 5')).toBeInTheDocument()
  })

  it('a cooling wish says so and its Done button is quiet', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({ cooling: true, cooling_until: '2026-09-25' })] }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText(/cooling off until/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark Bike done' })).toHaveClass('wish__done--quiet')
  })

  describe('as a table', () => {
    const items = () => [
      wish({ id: 'w1', name: 'Bike', priority: 0, is_priority: true }),
      wish({ id: 'w2', name: 'Kayak', priority: 1, wait_reason: 'Until spring.' }),
    ]

    beforeEach(() => {
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: items() }),
        isLoading: false,
      } as never)
    })

    it('is one of the views, and is remembered', async () => {
      renderPanel()
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Table' }))
      expect(screen.getByRole('table')).toBeInTheDocument()
      expect(useGuideStore.getState().wishlistView).toBe('table')
    })

    it('lists every open wish in one order, the pinned ones marked, not floated', () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
      expect(rows).toHaveLength(2)
      expect(within(rows[0]).getByLabelText('Top priority')).toBeInTheDocument()
      // No strip above the table repeating the pinned wish as a card.
      expect(document.querySelector('article.wish')).toBeNull()
    })

    it('shows five columns until this device asks for more', () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      const headers = screen.getAllByRole('columnheader').map((h) => h.textContent)
      expect(headers).toEqual(['Wish', 'Cost', 'Price seen', 'Within reach', 'Envelope', ''])
      expect(screen.queryByText('Until spring.')).not.toBeInTheDocument()
    })

    it('adds a column from the Columns menu, remembers it, and goes back to the defaults', async () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      await userEvent.click(screen.getByText('Columns'))
      await userEvent.click(screen.getByRole('checkbox', { name: "Why I'm waiting" }))
      expect(screen.getByRole('columnheader', { name: "Why I'm waiting" })).toBeInTheDocument()
      expect(screen.getByText('Until spring.')).toBeInTheDocument()
      expect(useGuideStore.getState().wishTableColumns).toContain('why')
      // The name is always there and cannot be turned off.
      expect(screen.getByRole('checkbox', { name: 'Wish' })).toBeDisabled()
      await userEvent.click(screen.getByRole('button', { name: 'Back to the defaults' }))
      expect(useGuideStore.getState().wishTableColumns).toBeNull()
      expect(screen.queryByRole('columnheader', { name: "Why I'm waiting" })).toBeNull()
    })

    it('keeps the actions in a column pinned to the right edge', () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      const row = within(screen.getByRole('table')).getAllByRole('row')[1]
      const actions = within(row).getByRole('button', { name: 'Edit Bike' }).closest('td')
      expect(actions).toHaveClass('wish-table__actions')
    })

    it('opens the wish in full from its name, and the editor from there', async () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      await userEvent.click(screen.getByRole('button', { name: 'Kayak' }))
      const sheet = await screen.findByRole('dialog', { name: 'Kayak' })
      expect(within(sheet).getByRole('heading', { name: 'Price history' })).toBeInTheDocument()
      expect(within(sheet).getByRole('heading', { name: 'Add a price' })).toBeInTheDocument()
      await userEvent.click(within(sheet).getByRole('button', { name: 'Edit' }))
      expect(await screen.findByLabelText('What')).toHaveValue('Kayak')
    })

    describe('from a link to one wish', () => {
      const address = () => screen.getByLabelText('address').textContent

      it('opens that wish in full, whichever view is up', async () => {
        renderPanel(wishHref('w2'))
        expect(await screen.findByRole('dialog', { name: 'Kayak' })).toBeInTheDocument()
      })

      it('drops the link from the address before the sheet opens', async () => {
        // The sheet takes a history entry of its own when it opens. Were the
        // address rewritten after that, it would be the sheet's entry that
        // changed, and Back would land on the link and open the sheet again.
        // An earlier test's sheet may have left its entry on top, and the
        // sheet does not push over its own.
        window.history.replaceState(null, '')
        const pushes: (string | null)[] = []
        const push = vi.spyOn(window.history, 'pushState').mockImplementation((state) => {
          if ((state as { igabSheet?: string } | null)?.igabSheet) pushes.push(address())
        })
        try {
          renderPanel(wishHref('w2'))
          await screen.findByRole('dialog', { name: 'Kayak' })
          expect(address()).toBe('/wishlist')
          expect(pushes).toEqual(['/wishlist'])
        } finally {
          push.mockRestore()
        }
      })

      it('keeps the rest of the address', async () => {
        renderPanel(`${wishHref('w2')}&from=chat`)
        await screen.findByRole('dialog', { name: 'Kayak' })
        expect(address()).toBe('/wishlist?from=chat')
      })

      it('stays closed once closed', async () => {
        renderPanel(wishHref('w2'))
        const sheet = await screen.findByRole('dialog', { name: 'Kayak' })
        await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Kayak' })).toBeNull())
      })

      it('opens nothing for a wish no longer on the list', async () => {
        // Bought, dropped or undone since the link was made.
        renderPanel(wishHref('gone'))
        await waitFor(() => expect(address()).toBe('/wishlist'))
        expect(screen.queryByRole('dialog')).toBeNull()
      })
    })

    it('a wish with no price offers to add one, at the form', async () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      await userEvent.click(screen.getByRole('button', { name: 'Add a price for Kayak' }))
      const sheet = await screen.findByRole('dialog', { name: 'Kayak' })
      expect(within(sheet).getByLabelText('Price')).toHaveFocus()
    })

    it('still searches', async () => {
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      await userEvent.type(screen.getByLabelText('Search the wishlist'), 'kay')
      const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
      expect(rows).toHaveLength(1)
    })
  })

  it('says on the card why a wish is waiting', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({ wait_reason: 'Until spring.' })] }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText('Waiting because')).toBeInTheDocument()
    expect(screen.getByText(/Until spring\./)).toBeInTheDocument()
  })

  it('the hero holds what is pinned — nothing more', () => {
    const items = [0, 1, 2, 3, 4].map((p) =>
      wish({ name: `W${p}`, priority: p, is_priority: p < 2 })
    )
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items }),
      isLoading: false,
    } as never)
    const { container } = renderPanel()
    const hero = container.querySelector('.guide-wishlist__hero')!
    expect(within(hero as HTMLElement).getAllByRole('article')).toHaveLength(2)
    expect(container.querySelectorAll('.wish')).toHaveLength(5)
  })

  it('nothing pinned means no strip — the list renders once, inside the card', () => {
    const items = [0, 1, 2, 3].map((p) => wish({ name: `W${p}`, priority: p }))
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items }),
      isLoading: false,
    } as never)
    const { container } = renderPanel()
    expect(container.querySelector('.guide-wishlist__hero')).toBeNull()
    const list = container.querySelector('.guide-wishlist__list')!
    expect(within(list as HTMLElement).getAllByRole('article')).toHaveLength(4)
  })

  it('prioritize pins, unpin unpins, and a full strip goes quiet', () => {
    const items = [0, 1, 2, 3].map((p) => wish({ name: `W${p}`, priority: p, is_priority: p < 3 }))
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items }),
      isLoading: false,
    } as never)
    renderPanel()
    // Three pinned cards say Unpin; the fourth's Prioritize is disabled at the
    // cap. Each button names its own wish, so a screen reader reading the page
    // gets "Unpin W0", not four identical "Unpin"s.
    expect(screen.getAllByRole('button', { name: /^Unpin / })).toHaveLength(3)
    const prioritize = screen.getByRole('button', { name: /^Prioritize / })
    expect(prioritize).toBeDisabled()
    expect(prioritize).toHaveAttribute('title', expect.stringContaining('unpin one first'))

    fireEvent.click(screen.getByRole('button', { name: 'Unpin W0' }))
    const update = vi.mocked(wishlistApi.useUpdateWish).mock.results.at(-1)!.value
    expect(update.mutate).toHaveBeenCalledWith({ id: 'W0', is_priority: false })
  })

  it('a list that is all pinned says so instead of an empty card', () => {
    const items = [0, 1].map((p) => wish({ name: `W${p}`, priority: p, is_priority: true }))
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText(/sits in your top priorities above/)).toBeInTheDocument()
  })

  it('the hero is labeled and folds away, and says how full it is', () => {
    const items = [0, 1, 2, 3, 4].map((p) =>
      wish({ name: `W${p}`, priority: p, is_priority: p < 3 })
    )
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items }),
      isLoading: false,
    } as never)
    const { container } = renderPanel()
    const toggle = screen.getByRole('button', { name: /top priorities/i })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveTextContent('3/3')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('.guide-wishlist__hero')).toBeNull()
    // The card below is untouched — the fold hides the strip, not the wishes' data.
    expect(container.querySelectorAll('.guide-wishlist__list .wish')).toHaveLength(2)
  })

  it('projects view never draws a hero wish a second time', () => {
    // Regression: it grouped `filtered`, so every hero wish also rendered in
    // its project section — same id, two articles.
    const projects: WishlistProject[] = [
      {
        id: 'pa',
        name: 'Porch',
        category_id: null,
        category_name: null,
        notes: null,
        sort_order: 0,
        summary: {
          item_count: 2,
          open_count: 2,
          total_cost: 400,
          affordable_now: 0,
          funded_by: null,
          state: 'months',
          complete: false,
        },
      },
    ]
    const items = [
      wish({ name: 'W0', priority: 0, project_id: 'pa', is_priority: true }),
      wish({ name: 'W1', priority: 1, project_id: 'pa', is_priority: true }),
      wish({ name: 'W2', priority: 2, is_priority: true }),
      wish({ name: 'W3', priority: 3 }),
      wish({ name: 'W4', priority: 4 }),
    ]
    useGuideStore.setState({ wishlistView: 'projects' })
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items, projects }),
      isLoading: false,
    } as never)
    const { container } = renderPanel()
    expect(container.querySelectorAll('.wish')).toHaveLength(5)
    // The project whose every wish is a top priority says so instead of
    // claiming to be empty.
    expect(screen.getByText(/sits in your top priorities above/)).toBeInTheDocument()
    expect(screen.queryByText('Nothing on it yet.')).not.toBeInTheDocument()
    // A hero floats above the sections, so it names its project itself —
    // both Porch wishes in the strip carry the chip.
    const hero = container.querySelector('.guide-wishlist__hero')!
    expect(within(hero as HTMLElement).getAllByText('Porch')).toHaveLength(2)
  })

  it('collapse all folds every project section at once, and only offers itself there', () => {
    const projects: WishlistProject[] = [
      {
        id: 'pa',
        name: 'Porch',
        category_id: null,
        category_name: null,
        notes: null,
        sort_order: 0,
        summary: {
          item_count: 1,
          open_count: 1,
          total_cost: 400,
          affordable_now: 0,
          funded_by: null,
          state: 'months',
          complete: false,
        },
      },
    ]
    const items = [
      wish({ name: 'W0', priority: 0, project_id: 'pa' }),
      wish({ name: 'W1', priority: 1 }),
    ]
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items, projects }),
      isLoading: false,
    } as never)

    useGuideStore.setState({ wishlistView: 'projects' })
    const { container } = renderPanel()
    expect(container.querySelectorAll('.wish')).toHaveLength(2)

    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }))
    expect(container.querySelectorAll('.wish')).toHaveLength(0)
    // Both the Porch section and the loose "Other wants" section fold.
    expect(useGuideStore.getState().collapsedWishProjects).toEqual(['pa', 'loose'])

    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(container.querySelectorAll('.wish')).toHaveLength(2)
  })

  it('flat view has no sections to fold, so it offers no collapse-all', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({ name: 'W0' })] }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.queryByRole('button', { name: /Collapse all|Expand all/ })).toBeNull()
  })

  it('a search with no matches says so instead of an empty card', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({ name: 'Bike' })] }),
      isLoading: false,
    } as never)
    const { container } = renderPanel()
    fireEvent.change(screen.getByLabelText('Search the wishlist'), {
      target: { value: 'kayak' },
    })
    expect(screen.getByText(/Nothing matches/)).toBeInTheDocument()
    expect(container.querySelector('.guide-wishlist__hero')).toBeNull()
  })

  it('history is collapsed by default', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({
        items: [wish({})],
        history: [wish({ name: 'Old', status: 'done', reach: null })],
      }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.queryByText(/dropped|done/)).not.toBeInTheDocument()
    expect(screen.getByText('History')).toBeInTheDocument()
  })

  describe('destructive actions ask first and offer the change back', () => {
    it('a delete is confirmed, not fired on click', async () => {
      const mutateAsync = vi.fn().mockResolvedValue({ envelope: null })
      vi.mocked(wishlistApi.useDeleteWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never)
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [wish({})] }),
        isLoading: false,
      } as never)
      confirmAsync.mockResolvedValue(false)
      renderPanel()

      fireEvent.click(screen.getByRole('button', { name: 'Delete Bike' }))
      await waitFor(() => expect(confirmAsync).toHaveBeenCalled())
      // Declined: nothing was deleted. A wish with no envelope of its own
      // used to vanish here with no dialog and no toast at all.
      expect(mutateAsync).not.toHaveBeenCalled()
    })

    it('a confirmed delete offers the undo every other feature offers', async () => {
      const mutateAsync = vi.fn().mockResolvedValue({ envelope: null })
      vi.mocked(wishlistApi.useDeleteWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never)
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [wish({})] }),
        isLoading: false,
      } as never)
      confirmAsync.mockResolvedValue(true)
      renderPanel()

      fireEvent.click(screen.getByRole('button', { name: 'Delete Bike' }))
      await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith('w'))
      await waitFor(() => expect(notify).toHaveBeenCalledWith('Bike deleted', 'latest'))
    })

    it('dropping says so and offers it back', async () => {
      const mutateAsync = vi.fn().mockResolvedValue(wish({ status: 'dropped' }))
      vi.mocked(wishlistApi.useUpdateWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never)
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [wish({})] }),
        isLoading: false,
      } as never)
      renderPanel()

      fireEvent.click(screen.getByRole('button', { name: 'Drop Bike' }))
      await waitFor(() => expect(notify).toHaveBeenCalledWith('Bike dropped', 'latest'))
    })

    it("each row has the card's actions, from the same handlers", async () => {
      const deleteAsync = vi.fn().mockResolvedValue({ envelope: null })
      vi.mocked(wishlistApi.useDeleteWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync: deleteAsync,
        isPending: false,
      } as never)
      const updateAsync = vi.fn().mockResolvedValue(wish({ status: 'dropped' }))
      const updateMutate = vi.fn()
      vi.mocked(wishlistApi.useUpdateWish).mockReturnValue({
        mutate: updateMutate,
        mutateAsync: updateAsync,
        isPending: false,
      } as never)
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [wish({})] }),
        isLoading: false,
      } as never)
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      const row = within(screen.getByRole('table')).getAllByRole('row')[1]

      fireEvent.click(within(row).getByRole('button', { name: 'Prioritize Bike' }))
      expect(updateMutate).toHaveBeenCalledWith({ id: 'w', is_priority: true })

      // Drop and Delete end a wish, so they wait behind ⋯.
      fireEvent.click(within(row).getByRole('button', { name: 'More actions for Bike' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Drop/ }))
      await waitFor(() => expect(notify).toHaveBeenCalledWith('Bike dropped', 'latest'))

      confirmAsync.mockResolvedValue(true)
      fireEvent.click(within(row).getByRole('button', { name: 'More actions for Bike' }))
      fireEvent.click(screen.getByRole('menuitem', { name: /Delete/ }))
      await waitFor(() => expect(deleteAsync).toHaveBeenCalledWith('w'))

      fireEvent.click(within(row).getByRole('button', { name: 'Edit Bike' }))
      expect(await screen.findByLabelText('What')).toHaveValue('Bike')
    })

    it('a row marks its wish done, and its pin goes quiet at the cap with its reason', async () => {
      const updateAsync = vi.fn().mockResolvedValue(wish({ status: 'done' }))
      vi.mocked(wishlistApi.useUpdateWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync: updateAsync,
        isPending: false,
      } as never)
      const pinned = [0, 1, 2].map((p) =>
        wish({ id: `P${p}`, name: `W${p}`, priority: p, is_priority: true })
      )
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [...pinned, wish({ priority: 3 })], priority_limit: 3 }),
        isLoading: false,
      } as never)
      useGuideStore.setState({ wishlistView: 'table' })
      renderPanel()
      const pin = screen.getByRole('button', { name: 'Prioritize Bike' })
      expect(pin).toBeDisabled()
      expect(pin).toHaveTextContent('Pins full')

      fireEvent.click(screen.getByRole('button', { name: 'Mark Bike done' }))
      await waitFor(() => expect(updateAsync).toHaveBeenCalled())
    })
  })

  it('says so when the list cannot be loaded, rather than looking empty', () => {
    const refetch = vi.fn()
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch,
    } as never)
    renderPanel()
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalled()
  })

  describe('an ended wish leaves its envelope standing', () => {
    const held = {
      category_id: 'c',
      name: 'Bike',
      available: 400,
      has_goal: true,
    }

    it('dropping a funded wish asks where the money should go', async () => {
      const dropped = wish({ status: 'dropped', settlement: held })
      const mutateAsync = vi.fn().mockResolvedValue(dropped)
      vi.mocked(wishlistApi.useUpdateWish).mockReturnValue({
        mutate: vi.fn(),
        mutateAsync,
        isPending: false,
      } as never)
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({ items: [], history: [dropped] }),
        isLoading: false,
      } as never)
      // The card is gone from `items` by the time the dialog opens, which is
      // why the panel looks the wish back up by id rather than holding it.
      renderPanel()
      fireEvent.click(screen.getByText('History'))
      fireEvent.click(screen.getByRole('button', { name: /still in Bike/ }))
      expect(await screen.findByText(/Where should this money go/)).toBeInTheDocument()
    })

    it('the history row goes on asking after the dialog is dismissed', () => {
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({
          items: [],
          history: [wish({ name: 'Old', status: 'dropped', settlement: held, reach: null })],
        }),
        isLoading: false,
      } as never)
      renderPanel()
      fireEvent.click(screen.getByText('History'))
      // Money parked under a name already decided against must not be
      // reachable only through a dialog someone can close.
      expect(screen.getByRole('button', { name: /still in Bike/ })).toBeInTheDocument()
    })

    it('a settled wish says nothing', () => {
      vi.mocked(wishlistApi.useWishlist).mockReturnValue({
        data: payload({
          items: [],
          history: [wish({ name: 'Old', status: 'dropped', settlement: null, reach: null })],
        }),
        isLoading: false,
      } as never)
      renderPanel()
      fireEvent.click(screen.getByText('History'))
      expect(screen.queryByRole('button', { name: /still in/ })).not.toBeInTheDocument()
    })
  })

  it('renders the drains it is served, with the distance', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({
        items: [wish({})],
        drains: {
          month: '2026-08-01',
          total: 60,
          moves: [
            {
              move_id: 'm1',
              month: '2026-08-01',
              date: '2026-08-12T09:30:00Z',
              amount: 60,
              from_category_id: 'c',
              from_name: 'Bike',
              to_category_id: 'd',
              to_name: 'Dining Out',
              affected: [{ item_id: 'w', name: 'Bike', months_further: 0.6 }],
            },
          ],
        },
      }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText('Bike → Dining Out')).toBeInTheDocument()
    expect(screen.getByText(/about 3 weeks further away/)).toBeInTheDocument()
  })

  it('offers the review only when something is due', () => {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({ items: [wish({ review_due: true })], review_due_count: 1 }),
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByRole('button', { name: 'Review' })).toBeInTheDocument()
  })

  it('reads as switched off when the preference is off', () => {
    vi.mocked(useGuideOverview).mockReturnValue({
      data: {
        concepts: [],
        thresholds: {},
        preferences: { personalization: true, checkup: true, wishlist: false },
        progress: {},
      },
    } as never)
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: undefined,
      isLoading: false,
    } as never)
    renderPanel()
    expect(screen.getByText(/switched off/)).toBeInTheDocument()
  })
})

describe('whose wishes', () => {
  const jane = { user_id: 'u-jane', email: 'jane@example.com', display_name: 'Jane Doe' }
  const sam = { user_id: 'u-sam', email: 'sam@example.com', display_name: 'Sam Rivera' }

  function owned() {
    vi.mocked(wishlistApi.useWishlist).mockReturnValue({
      data: payload({
        items: [
          wish({ id: 'k', name: 'Kayak', owner_user_id: 'u-jane' }),
          wish({ id: 'g', name: 'Grinder', owner_user_id: 'u-sam' }),
          wish({ id: 's', name: 'Sofa', owner_user_id: null }),
        ],
      }),
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof wishlistApi.useWishlist>)
  }

  it('says nothing about owners on a budget of one', () => {
    members.value = [jane]
    owned()
    // Even a device that asked for it on a shared budget shows none here.
    useGuideStore.setState({ wishlistView: 'table', wishTableColumns: ['owner', 'cost'] })
    renderPanel()
    expect(screen.queryByRole('group', { name: 'Whose wishes' })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Owner' })).not.toBeInTheDocument()
  })

  it('shows whose each wish is and narrows the list to one person', async () => {
    members.value = [jane, sam]
    owned()
    // Owner is a column to ask for, offered only where there are owners.
    useGuideStore.setState({ wishlistView: 'table', wishTableColumns: ['owner', 'cost'] })
    renderPanel()
    expect(screen.getByRole('columnheader', { name: 'Owner' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Household' })).toBeInTheDocument()
    const filters = screen.getByRole('group', { name: 'Whose wishes' })
    await userEvent.click(within(filters).getByRole('button', { name: 'Sam Rivera' }))
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Grinder')])
    await userEvent.click(within(filters).getByRole('button', { name: 'Household' }))
    expect(screen.getByRole('table')).toHaveTextContent('Sofa')
    expect(screen.getByRole('table')).not.toHaveTextContent('Kayak')
  })

  it('puts the owner on each card', () => {
    members.value = [jane, sam]
    owned()
    renderPanel()
    expect(screen.getAllByTitle('Whose wish').map((c) => c.textContent)).toEqual(
      expect.arrayContaining(['Jane Doe', 'Sam Rivera', 'Household'])
    )
  })
})
