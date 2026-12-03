import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PageReading, Wish } from '../../../api/wishlist'
import { useAppStore } from '../../../stores/appStore'
import { today } from '../../../utils/dates'

const add = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }))
const remove = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }))
const check = vi.hoisted(() => ({ mutateAsync: vi.fn(), isPending: false }))
const readings = vi.hoisted(() => ({ value: [] as PageReading[] }))
vi.mock('../../../api/wishlist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/wishlist')>()),
  useWishReadings: () => ({ data: readings.value, isLoading: false }),
  useAddWishPrice: () => add,
  useRemoveWishPrice: () => remove,
  useCheckWishPrice: () => check,
  usePageSnapshotPicture: () => ({ data: undefined }),
}))
const confirm = vi.hoisted(() => vi.fn())
vi.mock('../../../stores/confirmStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../stores/confirmStore')>()),
  confirmAsync: (...args: unknown[]) => confirm(...args),
}))
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('react-hot-toast', () => ({ default: toasts }))
// A chart measures its box, which jsdom does not have; the sheet's own
// behaviour is what is under test here.
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: () => null,
}))

import { WishDetailsSheet } from './WishDetailsSheet'

const NOTE_MAX = 120

function wish(over: Partial<Wish> = {}): Wish {
  return {
    id: 'w1',
    name: 'Oak standing desk',
    url: null,
    cost: 420,
    price_seen: null,
    project_id: null,
    owner_user_id: null,
    wait_reason: null,
    added_on: '2026-10-14',
    cooling_until: null,
    cooling: false,
    is_priority: false,
    funding: {
      mode: 'own',
      category_id: 'c',
      category_name: 'Home Office',
      inherited: false,
      owns_envelope: true,
      target_date: null,
    },
    reach: { state: 'months', months: 2, date: '2027-02-01', ahead_cost: 0, progress: 0.4 },
    ...over,
  } as Wish
}

function reading(over: Partial<PageReading>): PageReading {
  return {
    id: 'r',
    url: 'https://shop.example.com/desks/oak',
    final_url: 'https://shop.example.com/desks/oak',
    title: null,
    price: 379,
    currency: 'USD',
    via: 'browser',
    source: 'check',
    has_screenshot: false,
    seen_at: '2026-12-02T12:00:00Z',
    seen_on: null,
    note: null,
    user_name: null,
    ...over,
  }
}

function open(w: Wish = wish(), at?: 'top' | 'history' | 'add') {
  const onEdit = vi.fn()
  render(
    <WishDetailsSheet
      wish={w}
      projects={[]}
      at={at}
      maxNote={NOTE_MAX}
      onEdit={onEdit}
      onClose={vi.fn()}
    />
  )
  return { onEdit, sheet: screen.getByRole('dialog', { name: w.name }) }
}

beforeEach(() => {
  useAppStore.setState({ currentBudgetId: 'b1' })
  readings.value = []
  for (const m of [add, remove, check]) m.mutateAsync.mockReset()
  confirm.mockReset()
  toasts.success.mockReset()
  toasts.error.mockReset()
})

describe('WishDetailsSheet', () => {
  it('lists every reading, says where each came from, and offers Remove only on a hand-entered one', () => {
    readings.value = [
      reading({ id: 'page', via: 'browser' }),
      reading({
        id: 'hand',
        price: 399,
        source: 'hand',
        url: null,
        final_url: null,
        via: null,
        user_name: 'Jane',
        note: 'In store',
        seen_at: '2026-11-09T12:00:00Z',
      }),
    ]
    const { sheet } = open(wish({ url: 'https://shop.example.com/desks/oak' }))
    const rows = within(within(sheet).getByRole('table')).getAllByRole('row').slice(1)
    expect(rows[0]).toHaveTextContent('Page · Browser')
    expect(within(rows[0]).queryByRole('button', { name: /Remove/ })).toBeNull()
    expect(rows[1]).toHaveTextContent('Entered by Jane · In store')
    expect(within(rows[1]).getByRole('button', { name: /Remove the price/ })).toBeInTheDocument()
  })

  it('asks before removing a hand-entered price, and removes it on yes', async () => {
    readings.value = [
      reading({ id: 'hand', source: 'hand', via: null, user_name: 'Jane', seen_on: '2026-11-09' }),
    ]
    remove.mutateAsync.mockResolvedValue(undefined)
    confirm.mockResolvedValue(true)
    const { sheet } = open()
    await userEvent.click(within(sheet).getByRole('button', { name: /Remove the price/ }))
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }))
    expect(remove.mutateAsync).toHaveBeenCalledWith({ wishId: 'w1', readingId: 'hand' })
  })

  it('keeps the price when the question is answered no', async () => {
    readings.value = [reading({ id: 'hand', source: 'hand', via: null, seen_on: '2026-11-09' })]
    confirm.mockResolvedValue(false)
    const { sheet } = open()
    await userEvent.click(within(sheet).getByRole('button', { name: /Remove the price/ }))
    expect(remove.mutateAsync).not.toHaveBeenCalled()
  })

  it('shows a hand-entered price on the day chosen', () => {
    readings.value = [
      reading({
        id: 'hand',
        source: 'hand',
        via: null,
        seen_on: '2026-12-01',
        seen_at: '2026-12-02T07:59:59Z',
      }),
    ]
    const { sheet } = open()
    expect(within(sheet).getByRole('table')).toHaveTextContent('Dec 1, 2026')
  })

  it('caps "where" at the served limit', () => {
    const { sheet } = open()
    expect(within(sheet).getByLabelText('Where (optional)')).toHaveAttribute(
      'maxLength',
      String(NOTE_MAX)
    )
  })

  it('offers Check the page now only for a wish with a link', () => {
    const { sheet } = open()
    expect(within(sheet).queryByRole('button', { name: 'Check the page now' })).toBeNull()
  })

  it('adds a price someone saw, on the day they chose', async () => {
    add.mutateAsync.mockResolvedValue(reading({ source: 'hand' }))
    const { sheet } = open(wish(), 'add')
    const price = within(sheet).getByLabelText('Price')
    expect(price).toHaveFocus()
    await userEvent.type(price, '389.99')
    await userEvent.type(within(sheet).getByLabelText('Where (optional)'), 'In store')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add' }))
    await waitFor(() =>
      expect(add.mutateAsync).toHaveBeenCalledWith({
        wishId: 'w1',
        body: { price: 389.99, seen_on: today(), note: 'In store' },
      })
    )
    expect(toasts.success).toHaveBeenCalledWith('Price added')
  })

  it('says why before sending a price it cannot read', async () => {
    const { sheet } = open()
    await userEvent.type(within(sheet).getByLabelText('Price'), '0')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add' }))
    expect(within(sheet).getByRole('alert')).toHaveTextContent('Enter a price above zero')
    expect(add.mutateAsync).not.toHaveBeenCalled()
  })

  it("says the server's reason when it refuses", async () => {
    add.mutateAsync.mockRejectedValue({
      isAxiosError: true,
      response: { data: { detail: "A price can't be entered for a day that hasn't come yet." } },
    })
    const { sheet } = open()
    await userEvent.type(within(sheet).getByLabelText('Price'), '10')
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add' }))
    expect(await within(sheet).findByRole('alert')).toHaveTextContent("hasn't come yet")
  })

  it('opens the editor from Edit', async () => {
    const { sheet, onEdit } = open()
    await userEvent.click(within(sheet).getByRole('button', { name: 'Edit' }))
    expect(onEdit).toHaveBeenCalled()
  })
})
