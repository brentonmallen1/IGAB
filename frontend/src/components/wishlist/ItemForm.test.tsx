import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SimilarWish, Wish, Wishlist } from '../../api/wishlist'
import { makeWish, makeWishlistFigures } from '../../test-utils/factories'
import { today } from '../../utils/dates'

const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  fill: vi.fn(),
  check: vi.fn(),
  setPicture: vi.fn(),
  removePicture: vi.fn(),
  similar: [] as SimilarWish[],
}))
const notify = vi.hoisted(() => vi.fn())

vi.mock('../../api/wishlist', () => ({
  useCreateWish: () => ({ mutateAsync: api.create }),
  useUpdateWish: () => ({ mutateAsync: api.update }),
  useLinkFill: () => ({ mutate: api.fill, isPending: false }),
  useCheckWishPrice: () => ({ mutate: api.check }),
  useSetWishPicture: () => ({ mutate: vi.fn(), mutateAsync: api.setPicture, isPending: false }),
  useRemoveWishPicture: () => ({ mutate: api.removePicture, isPending: false }),
  useSimilarWishes: () => ({ data: api.similar }),
  useCreateWishTag: () => ({ mutateAsync: vi.fn() }),
  useWishPicture: () => ({ data: undefined }),
}))
vi.mock('../../api/categories', () => ({
  useCategories: () => ({
    data: [
      { id: 'c-hobbies', name: 'Hobbies', category_group_id: 'g-fun', is_assignable: true },
      { id: 'c-card', name: 'Sapphire Visa', category_group_id: 'g-fun', is_assignable: false },
    ],
  }),
  useCategoryGroups: () => ({ data: [{ id: 'g-fun', name: 'Fun' }] }),
}))
vi.mock('../../api/budgets', () => ({
  useBudgetMonth: () => ({
    data: { category_balances: [{ category_id: 'c-hobbies', available: 420 }] },
  }),
}))
vi.mock('../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${n.toFixed(2)}`,
    formatDayMonth: (d: string) => d.slice(5),
  }),
}))
vi.mock('../../hooks/useMediaQuery', () => ({
  useIsMobile: () => false,
  useIsTouch: () => false,
  useMediaQuery: () => false,
}))
vi.mock('../../utils/toastUndo', () => ({ useUndoToast: () => notify }))

import { ItemForm } from './ItemForm'

const MEMBERS = [
  {
    user_id: 'u-jane',
    email: 'jane.doe@example.com',
    display_name: 'Jane',
    role: 'owner' as const,
  },
  {
    user_id: 'u-sam',
    email: 'sam.rivera@example.com',
    display_name: 'Sam',
    role: 'member' as const,
  },
]

const tent = makeWish({
  id: 'tent',
  name: 'Ultralight tent',
  price: 389,
  owner_user_id: null,
  is_priority: true,
})

function wishlist(items: Wish[] = [tent]): Wishlist {
  return {
    enabled: true,
    reads_links: true,
    items,
    tags: [],
    figures: makeWishlistFigures(),
    settings: { cooling_days: 30 },
    limits: {
      max_cooling_days: 365,
      max_name: 200,
      max_vendor: 120,
      max_url: 2000,
      max_notes: 10000,
      max_wait_reason: 500,
      max_let_go_reason: 500,
      max_tag: 40,
      max_price_note: 120,
    },
  }
}

const onClose = vi.fn()
const onOpen = vi.fn()

function openForm(editing: Wish | null = null) {
  return render(
    <ItemForm
      budgetId="b1"
      wishlist={wishlist()}
      members={MEMBERS}
      meId="u-jane"
      editing={editing}
      onClose={onClose}
      onOpen={onOpen}
    />
  )
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  for (const f of [api.create, api.update, api.fill, api.check, api.setPicture, api.removePicture])
    f.mockReset()
  notify.mockReset()
  onClose.mockReset()
  onOpen.mockReset()
  api.similar = []
  api.create.mockImplementation(async (body: Partial<Wish>) => ({
    ...makeWish({ id: 'new', name: body.name }),
    change_batch: 'batch-1',
  }))
  api.update.mockImplementation(async ({ id }: { id: string }) => makeWish({ id }))
})

describe('adding an item', () => {
  it('sends what was typed, as the person adding’s, cooling for the usual 30 days', async () => {
    openForm()
    type('Item', 'Trekking poles')
    type('Vendor', 'Trailhead Outfitters')
    type('Price', '119')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to the wishlist' }))
    })
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Trekking poles',
        vendor: 'Trailhead Outfitters',
        price: 119,
        owner_user_id: 'u-jane',
        cooling_days: 30,
        mark_kind: 'none',
      })
    )
    expect(api.create.mock.calls[0][0]).not.toHaveProperty('is_priority')
    // One undo takes back the add, whatever else it did.
    expect(notify).toHaveBeenCalledWith('Added Trekking poles to the wishlist', {
      batch: 'batch-1',
    })
    expect(onClose).toHaveBeenCalled()
  })

  it('says what to fix and sends nothing when the name or price is missing', async () => {
    openForm()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to the wishlist' }))
    })
    expect(screen.getByText('Name the item')).toBeInTheDocument()
    expect(screen.getByText('Enter the price, like 119.00')).toBeInTheDocument()
    expect(api.create).not.toHaveBeenCalled()
  })

  it('says when the cool-off would end, and that nothing is bought or set aside', () => {
    openForm()
    fireEvent.click(screen.getByRole('tab', { name: 'Wait' }))
    expect(screen.getByText(/^Ends .* · your default$/)).toBeInTheDocument()
    expect(screen.getByText('Nothing is bought or set aside')).toBeInTheDocument()
  })

  it('names the priority it would take over from, for the owner chosen', () => {
    openForm()
    fireEvent.click(screen.getByRole('radio', { name: 'Household' }))
    // A flag beside Whose, not a labelled switch; what it replaces shows
    // once it is on.
    const flag = screen.getByRole('button', { name: 'The household’s priority' })
    expect(flag).toHaveTextContent('')
    expect(screen.queryByText('Replaces Ultralight tent')).not.toBeInTheDocument()
    fireEvent.click(flag)
    expect(flag).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Replaces Ultralight tent')).toBeInTheDocument()
  })

  it('a picture chosen while adding is sent once the item exists, in its undo', async () => {
    openForm()
    type('Item', 'Trekking poles')
    type('Price', '119')
    const file = new File(['x'], 'poles.png', { type: 'image/png' })
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    URL.createObjectURL = vi.fn(() => 'blob:poles')
    URL.revokeObjectURL = vi.fn()
    fireEvent.change(input, { target: { files: [file] } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to the wishlist' }))
    })
    expect(api.setPicture).toHaveBeenCalledWith({ id: 'new', file, batch: 'batch-1' })
  })
})

describe('a picture from a link', () => {
  async function add() {
    type('Item', 'Trekking poles')
    type('Price', '119')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to the wishlist' }))
    })
  }

  it('a picture’s own address is shown, then sent for the server to fetch', async () => {
    openForm()
    fireEvent.click(screen.getByRole('button', { name: 'Picture from a link' }))
    type('Picture link', 'https://trailhead.example/img/poles.jpg')
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
    expect(screen.getByRole('img', { name: 'The picture from its page' })).toHaveAttribute(
      'src',
      'https://trailhead.example/img/poles.jpg'
    )
    await add()
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ picture_url: 'https://trailhead.example/img/poles.jpg' })
    )
  })

  it('something that is not an address is caught before it is sent', () => {
    openForm()
    fireEvent.click(screen.getByRole('button', { name: 'Picture from a link' }))
    type('Picture link', 'poles.jpg')
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
    expect(screen.getByText('Enter the picture’s address, starting with https://')).toBeVisible()
  })

  it('with link reading off, says so instead of taking one', () => {
    render(
      <MemoryRouter>
        <ItemForm
          budgetId="b1"
          wishlist={{ ...wishlist(), reads_links: false }}
          members={MEMBERS}
          meId="u-jane"
          editing={null}
          onClose={onClose}
          onOpen={onOpen}
        />
      </MemoryRouter>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Picture from a link' }))
    expect(screen.getByLabelText('Picture link')).toBeDisabled()
    expect(screen.getByText(/Reading links is off/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'turn it on in System → AI' })).toBeInTheDocument()
  })

  describe('saved with a link and no picture', () => {
    beforeEach(() => {
      api.create.mockImplementation(async (body: Partial<Wish>) => ({
        ...makeWish({ id: 'new', name: body.name }),
        read_link: true,
        change_batch: 'batch-1',
      }))
    })

    it('the read after the add takes its page’s picture, in the add’s undo', async () => {
      openForm()
      await add()
      expect(api.check).toHaveBeenCalledWith({ id: 'new', take_picture: true, batch: 'batch-1' })
    })

    it('not when a picture was chosen', async () => {
      openForm()
      URL.createObjectURL = vi.fn(() => 'blob:poles')
      URL.revokeObjectURL = vi.fn()
      const input = document.querySelector('input[type="file"]') as HTMLInputElement
      fireEvent.change(input, {
        target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] },
      })
      await add()
      expect(api.check).toHaveBeenCalledWith(expect.objectContaining({ take_picture: false }))
    })

    it('not when the person took the picture away', async () => {
      openForm()
      fireEvent.click(screen.getByRole('button', { name: 'Picture from a link' }))
      type('Picture link', 'https://trailhead.example/img/poles.jpg')
      fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
      fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }))
      await add()
      expect(api.create.mock.calls[0][0]).not.toHaveProperty('picture_url')
      expect(api.check).toHaveBeenCalledWith(expect.objectContaining({ take_picture: false }))
    })
  })
})

// The picture's actions were three text links stacked under it, and two
// different Remove buttons, grey, depending on where the picture came from.
describe('the picture’s actions', () => {
  const pick = () => {
    URL.createObjectURL = vi.fn(() => 'blob:poles')
    URL.revokeObjectURL = vi.fn()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'p.png', { type: 'image/png' })] },
    })
  }

  it('are icons with names, and Remove shows only with a picture, in red', () => {
    openForm()
    expect(screen.getByRole('button', { name: 'Upload a picture' })).toHaveTextContent('')
    expect(screen.getByRole('button', { name: 'Picture from a link' })).toHaveTextContent('')
    expect(screen.queryByRole('button', { name: 'Remove picture' })).not.toBeInTheDocument()
    pick()
    const remove = screen.getByRole('button', { name: 'Remove picture' })
    expect(remove).toHaveAttribute('data-variant', 'danger')
    expect(screen.getAllByRole('button', { name: 'Remove picture' })).toHaveLength(1)
  })

  it('the link button reads as on while its field is open', () => {
    openForm()
    const link = screen.getByRole('button', { name: 'Picture from a link' })
    fireEvent.click(link)
    expect(link).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('Picture link')).toBeInTheDocument()
  })

  it('editing, Remove drops a picture from a link and the saved one stays', () => {
    openForm(makeWish({ id: 'poles', picture_key: 'k1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Picture from a link' }))
    fireEvent.change(screen.getByLabelText('Picture link'), {
      target: { value: 'https://trailhead.example/img/poles.jpg' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Use it' }))
    expect(screen.getByAltText('The picture from its page')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }))
    expect(api.removePicture).not.toHaveBeenCalled()
    expect(screen.queryByAltText('The picture from its page')).not.toBeInTheDocument()
    // The saved one is back in the slot, and can still be removed.
    expect(screen.getByRole('button', { name: 'Remove picture' })).toBeInTheDocument()
  })

  it('editing, Remove takes the saved picture away at once', () => {
    api.removePicture.mockImplementation((_id: string, { onSuccess }) => onSuccess())
    openForm(makeWish({ id: 'poles', picture_key: 'k1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove picture' }))
    expect(api.removePicture).toHaveBeenCalledWith('poles', expect.anything())
    expect(screen.queryByRole('button', { name: 'Remove picture' })).not.toBeInTheDocument()
  })
})

describe('Fill from link', () => {
  it('fills the item, vendor, price and picture, and says to check them', () => {
    api.fill.mockImplementation((_url: string, { onSuccess }) =>
      onSuccess({
        url: 'https://trailhead.example/poles',
        title: 'Carbon trekking poles',
        vendor: 'trailhead.example',
        price: 119,
        currency: 'USD',
        price_left_out: false,
        image_url: 'https://trailhead.example/poles.jpg',
      })
    )
    openForm()
    type('Start from a link · optional', 'https://trailhead.example/poles')
    fireEvent.click(screen.getByRole('button', { name: 'Fill from link' }))
    expect(screen.getByLabelText('Item')).toHaveValue('Carbon trekking poles')
    expect(screen.getByLabelText('Vendor')).toHaveValue('trailhead.example')
    expect(screen.getByLabelText('Price')).toHaveValue('119.00')
    expect(screen.getByRole('img', { name: 'The picture from its page' })).toHaveAttribute(
      'src',
      'https://trailhead.example/poles.jpg'
    )
    expect(
      screen.getByText(
        'Filled in the picture, item, vendor and price. Check them; a store page can be wrong.'
      )
    ).toBeInTheDocument()
  })

  it('says why, in the server’s words, when the page could not be read', () => {
    api.fill.mockImplementation((_url: string, { onError }) =>
      onError({ response: { data: { detail: 'Reading links is switched off in System → AI.' } } })
    )
    openForm()
    type('Start from a link · optional', 'https://trailhead.example/poles')
    fireEvent.click(screen.getByRole('button', { name: 'Fill from link' }))
    expect(screen.getByText('Reading links is switched off in System → AI.')).toBeInTheDocument()
  })
})

describe('something like it is already on the list', () => {
  beforeEach(() => {
    api.similar = [{ item: tent, reason: 'name' }]
  })

  it('says so in one line, with three ways on', () => {
    openForm()
    expect(screen.getByText('You already have something like this')).toBeInTheDocument()
    expect(
      screen.getByText(/^Ultralight tent · Trailhead Outfitters · \$389\.00/)
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open that one' }))
    expect(onOpen).toHaveBeenCalledWith('tent')
  })

  it('“It’s a different thing” puts the notice away', () => {
    openForm()
    fireEvent.click(screen.getByRole('button', { name: 'It’s a different thing' }))
    expect(screen.queryByText('You already have something like this')).not.toBeInTheDocument()
  })

  it('“Replace it” puts what was typed on that item, keeping its wait and priority', async () => {
    openForm()
    type('Item', 'Ultralight tent, 2-person')
    type('Price', '349')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Replace it' }))
    })
    const sent = api.update.mock.calls[0][0]
    expect(sent).toMatchObject({ id: 'tent', name: 'Ultralight tent, 2-person', price: 349 })
    expect(sent).toMatchObject({ owner_user_id: null })
    expect(sent).not.toHaveProperty('cooling_days')
    expect(sent).not.toHaveProperty('is_priority')
    expect(api.create).not.toHaveBeenCalled()
    expect(onOpen).toHaveBeenCalledWith('tent')
  })
})

describe('the price watch', () => {
  it('is a tab of its own, and a mark waits for an envelope', () => {
    openForm()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Details',
      'Wait',
      'Price watch',
    ])
    expect(screen.queryByRole('radio', { name: 'Daily' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Price watch' }))
    expect(screen.getByRole('radio', { name: 'Drops by a percent or more' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Is at or under a price' })).toBeDisabled()
    expect(screen.getByText('Needs an envelope')).toBeInTheDocument()
  })

  it('with an envelope, offers the marks and says what the envelope holds', () => {
    openForm(makeWish({ envelope: { category_id: 'c-hobbies', name: 'Hobbies', available: 420 } }))
    // A figure beside its label, not a second "Hobbies holds …" under the
    // picker that read as another picker.
    const balance = screen.getByText('Available this month').closest('div')!
    expect(balance).toHaveTextContent('Available this month$420.00')
    expect(screen.queryByText(/Hobbies holds \$/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Price watch' }))
    expect(screen.getByRole('radio', { name: 'Drops by a percent or more' })).toBeEnabled()
  })

  it('a mark with no value, on save, opens the price watch tab at its error', async () => {
    openForm(makeWish({ envelope: { category_id: 'c-hobbies', name: 'Hobbies', available: 420 } }))
    fireEvent.click(screen.getByRole('tab', { name: 'Price watch' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Is at or under a price' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Details' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    expect(screen.getByRole('tab', { name: 'Price watch' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(screen.getByText('Enter a price, like 99.00')).toBeInTheDocument()
  })
})

describe('editing an item', () => {
  it('saves only what an edit changes and goes back to the item', async () => {
    const poles = makeWish({ id: 'poles', added_on: today() })
    openForm(poles)
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    type('Price', '109')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    })
    const sent = api.update.mock.calls[0][0]
    expect(sent).toMatchObject({ id: 'poles', price: 109 })
    expect(sent).not.toHaveProperty('cooling_days')
    expect(onOpen).toHaveBeenCalledWith('poles')
  })
})
