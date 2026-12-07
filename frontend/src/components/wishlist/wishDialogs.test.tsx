import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EndingPreview, Wish, Wishlist } from '../../api/wishlist'
import { makeWish, makeWishlistFigures } from '../../test-utils/factories'
import { today, yesterday } from '../../utils/dates'

/** The item's dialog and the three it hands over to: what each sends and
 *  says. The words themselves are pinned in wishDialogCopy.test.ts. */

const api = vi.hoisted(() => ({
  preview: { data: undefined as unknown, error: null as unknown },
  readings: [] as unknown[],
  previewArgs: [] as unknown[][],
  candidates: [] as unknown[],
  candidateArgs: [] as unknown[][],
  markBought: vi.fn(),
  letGo: vi.fn(),
  update: vi.fn(),
  setPriority: vi.fn(),
  del: vi.fn(),
  notice: vi.fn(),
  check: vi.fn(),
  addPrice: vi.fn(),
  createTag: vi.fn(),
  renameTag: vi.fn(),
  mergeTag: vi.fn(),
  deleteTag: vi.fn(),
}))
const notify = vi.hoisted(() => vi.fn())
const confirm = vi.hoisted(() => vi.fn())

const m = (fn: unknown) => ({ mutate: fn, mutateAsync: fn, isPending: false, variables: undefined })
vi.mock('../../api/wishlist', () => ({
  useEndingPreview: (...args: unknown[]) => {
    api.previewArgs.push(args)
    return api.preview
  },
  useMarkBought: () => m(api.markBought),
  usePurchaseCandidates: (...args: unknown[]) => {
    api.candidateArgs.push(args)
    return { data: api.candidates, isFetching: false }
  },
  useLetGo: () => m(api.letGo),
  useUpdateWish: () => m(api.update),
  useSetPriority: () => m(api.setPriority),
  useDeleteWish: () => m(api.del),
  useNoticeWish: () => m(api.notice),
  useCheckWishPrice: () => m(api.check),
  useAddWishPrice: () => m(api.addPrice),
  useWishReadings: () => ({ data: api.readings }),
  useWishPicture: () => ({ data: undefined }),
  useCreateWishTag: () => m(api.createTag),
  useRenameWishTag: () => m(api.renameTag),
  useMergeWishTag: () => m(api.mergeTag),
  useDeleteWishTag: () => m(api.deleteTag),
}))
vi.mock('../../api/categories', () => ({
  useCategories: () => ({
    data: [{ id: 'c-hobbies', name: 'Hobbies', category_group_id: 'g-fun', is_assignable: true }],
  }),
  useCategoryGroups: () => ({ data: [{ id: 'g-fun', name: 'Fun' }] }),
}))
vi.mock('../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${n.toFixed(0)}`,
    formatDayMonth: (d: string) => d.slice(5),
    formatDate: (d: string) => d,
  }),
}))
vi.mock('../../hooks/useMediaQuery', () => ({
  useIsMobile: () => false,
  useIsTouch: () => false,
  useMediaQuery: () => false,
}))
vi.mock('../../utils/toastUndo', () => ({ useUndoToast: () => notify }))
// The picker is a combobox of its own; here only what the item does with a
// choice matters.
vi.mock('./EnvelopePicker', () => ({
  EnvelopePicker: ({ onChange }: { onChange: (id: string | null) => void }) => (
    <button type="button" onClick={() => onChange(null)}>
      No envelope
    </button>
  ),
}))
vi.mock('../../stores/confirmStore', () => ({ confirmAsync: confirm }))

import { BoughtDialog } from './BoughtDialog'
import { ItemDetail } from './ItemDetail'
import { LetGoDialog } from './LetGoDialog'
import { TagsDialog } from './TagsDialog'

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

const poles = makeWish({
  id: 'poles',
  owner_user_id: 'u-jane',
  added_on: '2026-10-31',
  cooling: { until: '2026-11-30', days_left: 0, days_past: 5 },
  notes: '- **Carbon**, not aluminium',
  wait_reason: 'Borrowing a pair first.',
  envelope: { category_id: 'c-hobbies', name: 'Hobbies', available: 420 },
})

function wishlist(items: Wish[] = [poles]): Wishlist {
  return {
    enabled: true,
    reads_links: true,
    items,
    tags: [{ id: 't-out', name: 'Outdoors', wanted: 2, bought: 3, let_go: 0 }],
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
      max_quantity: 999,
    },
  }
}

const preview = (over: Partial<EndingPreview> = {}): EndingPreview => ({
  ending: { on: today(), days: 35, vs_cooling: 5, waited_out: true },
  figures: makeWishlistFigures({
    bought_after_cooling: 8,
    bought_count: 9,
    not_spent_total: 931,
    let_go_count: 5,
  }),
  in_window: true,
  price_of_these: 119,
  ...over,
})

beforeEach(() => {
  window.history.replaceState(null, '', '/')
  for (const f of Object.values(api))
    if (typeof f === 'function') (f as ReturnType<typeof vi.fn>).mockReset()
  api.preview = { data: preview(), error: null }
  api.candidates = []
  api.candidateArgs = []
  api.previewArgs = []
  api.readings = []
  notify.mockReset()
  confirm.mockReset()
})

describe('I bought it', () => {
  const mugs = makeWish({
    id: 'mugs',
    name: 'Camp mugs',
    price: 14,
    quantity: 3,
    added_on: '2026-10-31',
    cooling: { until: '2026-11-30', days_left: 0, days_past: 5 },
  })
  const charge = {
    id: 't-mugs',
    account_id: 'a-visa',
    on: today(),
    amount: -28,
    payee: 'Trailhead Outfitters',
    account: 'Sapphire Visa',
  }

  it('asks the server what each day would count as', () => {
    render(<BoughtDialog budgetId="b1" wish={poles} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(api.previewArgs.at(-1)).toEqual(['b1', 'poles', 'bought', today(), 1])
    expect(screen.getByText('Waited out, 5 days past the cool-off')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Yesterday' }))
    expect(api.previewArgs.at(-1)).toEqual(['b1', 'poles', 'bought', yesterday(), 1])
  })

  it('shows the server’s refusal of a day, not an outcome', () => {
    api.preview = {
      data: undefined,
      error: {
        response: { data: { detail: 'It was added on Oct 31; it was not bought before.' } },
      },
    }
    render(<BoughtDialog budgetId="b1" wish={poles} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(
      screen.getByText('It was added on Oct 31; it was not bought before.')
    ).toBeInTheDocument()
  })

  it('records the day and what was paid, offered at what it costs now', () => {
    const onDone = vi.fn()
    api.markBought.mockImplementation((_v, { onSuccess }) => onSuccess())
    render(<BoughtDialog budgetId="b1" wish={poles} onClose={vi.fn()} onDone={onDone} />)
    const paid = screen.getByLabelText('Paid, all together · optional')
    expect(paid).toHaveValue('119.00')
    fireEvent.change(paid, { target: { value: '109' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark as bought' }))
    expect(api.markBought.mock.calls[0][0]).toEqual({
      id: 'poles',
      on: today(),
      paid: 109,
      quantity: 1,
      transaction_id: null,
    })
    expect(notify).toHaveBeenCalledWith('Marked Trekking poles bought', 'latest')
    expect(onDone).toHaveBeenCalled()
  })

  it('an empty Paid is "not said", never zero; an unreadable one is refused', () => {
    render(<BoughtDialog budgetId="b1" wish={poles} onClose={vi.fn()} onDone={vi.fn()} />)
    const paid = screen.getByLabelText('Paid, all together · optional')
    fireEvent.change(paid, { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark as bought' }))
    expect(api.markBought).not.toHaveBeenCalled()
    expect(screen.getByText('Enter what you paid, like 119.00')).toBeInTheDocument()
    fireEvent.change(paid, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark as bought' }))
    expect(api.markBought.mock.calls[0][0]).toMatchObject({ paid: null })
  })

  it('asks how many only when several are wanted', () => {
    render(<BoughtDialog budgetId="b1" wish={poles} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(screen.queryByLabelText('How many did you buy')).not.toBeInTheDocument()
  })

  it('buys some of them: the count, the server’s price for that many, the rest stay', () => {
    api.preview = { data: preview({ price_of_these: 42 }), error: null }
    api.markBought.mockImplementation((_v, { onSuccess }) => onSuccess())
    render(<BoughtDialog budgetId="b1" wish={mugs} onClose={vi.fn()} onDone={vi.fn()} />)
    // All of them to start, and the button says so.
    expect(screen.getByRole('button', { name: 'Mark as bought' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'One fewer' }))
    // The preview is asked for that many; paid follows what it serves.
    expect(api.previewArgs.at(-1)).toEqual(['b1', 'mugs', 'bought', today(), 2])
    expect(screen.getByText(/1 stays wanted/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Bought 2 of 3' }))
    expect(api.markBought.mock.calls[0][0]).toMatchObject({ quantity: 2, paid: 42 })
    expect(notify).toHaveBeenCalledWith('Marked 2 of 3 Camp mugs bought', 'latest')
  })

  it('cannot step past what is wanted, and All puts it back', () => {
    render(<BoughtDialog budgetId="b1" wish={mugs} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'One more' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'One fewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'All 3' }))
    expect(screen.getByLabelText('How many did you buy')).toHaveValue('3')
  })

  it('a transaction picked after typing replaces what was typed', () => {
    api.candidates = [charge]
    render(<BoughtDialog budgetId="b1" wish={mugs} onClose={vi.fn()} onDone={vi.fn()} />)
    const paid = screen.getByLabelText('Paid, all together · optional')
    fireEvent.change(paid, { target: { value: '30' } })
    fireEvent.click(screen.getByRole('radio', { name: /Trailhead Outfitters/ }))
    expect(paid).toHaveValue('28.00')
  })

  it('links a register transaction, and paid takes its amount until typed over', () => {
    api.candidates = [charge]
    render(<BoughtDialog budgetId="b1" wish={mugs} onClose={vi.fn()} onDone={vi.fn()} />)
    expect(api.candidateArgs.at(-1)).toEqual(['b1', 'mugs', { on: today(), quantity: 3, q: '' }])
    fireEvent.click(screen.getByRole('radio', { name: /Trailhead Outfitters/ }))
    expect(screen.getByLabelText('Paid, all together · optional')).toHaveValue('28.00')
    expect(screen.getByText(/only this purchase points at it/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Mark as bought' }))
    expect(api.markBought.mock.calls[0][0]).toMatchObject({ transaction_id: 't-mugs', paid: 28 })
  })

  it('searches the whole register when asked', () => {
    render(<BoughtDialog budgetId="b1" wish={mugs} onClose={vi.fn()} onDone={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Search the register'), {
      target: { value: 'first try' },
    })
    expect(api.candidateArgs.at(-1)?.[2]).toMatchObject({ q: 'first try' })
  })
})

describe('Let it go', () => {
  it('says what is not spent, and keeps the reason with it', () => {
    api.preview = {
      data: preview({ ending: { on: today(), days: 35, vs_cooling: 5, waited_out: true } }),
      error: null,
    }
    api.letGo.mockImplementation((_v, { onSuccess }) => onSuccess())
    const onDone = vi.fn()
    render(
      <LetGoDialog
        budgetId="b1"
        wish={poles}
        limits={wishlist().limits}
        onClose={vi.fn()}
        onDone={onDone}
      />
    )
    expect(
      screen.getByText('Trailhead Outfitters · $119 · on the list 35 days')
    ).toBeInTheDocument()
    expect(screen.getByText('$119 not spent')).toBeInTheDocument()
    expect(
      screen.getByText('That brings this year to $931 not spent, across 5 things you let go.')
    ).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('What changed your mind? · optional'), {
      target: { value: ' Sam’s pair is fine. ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Let it go' }))
    expect(api.letGo.mock.calls[0][0]).toEqual({ id: 'poles', reason: 'Sam’s pair is fine.' })
    expect(onDone).toHaveBeenCalled()
  })
})

describe('the item, opened', () => {
  function detail(wish: Wish = poles, handlers: Partial<Record<string, () => void>> = {}) {
    // In a router: a bought purchase links to its register row.
    return (
      <MemoryRouter>
        <ItemDetail
          budgetId="b1"
          wish={wish}
          wishlist={wishlist([wish])}
          members={MEMBERS}
          onClose={handlers.onClose ?? vi.fn()}
          onEdit={handlers.onEdit ?? vi.fn()}
          onBought={handlers.onBought ?? vi.fn()}
          onLetGo={handlers.onLetGo ?? vi.fn()}
          onPutBack={handlers.onPutBack ?? vi.fn()}
        />
      </MemoryRouter>
    )
  }
  const openItem = (wish: Wish = poles, handlers: Partial<Record<string, () => void>> = {}) =>
    render(detail(wish, handlers))

  const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
  // The notes are in the main column, not a tab: shown, and edited in place.
  const typeNotes = (text: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: text } })
  }

  // Every group was stacked in the side panel, and the header's actions
  // were labelled buttons ("Make it Jane's priority", "Edit", "Delete").
  it('the side panel is tabs, opening on the envelope; the header acts by icons', () => {
    openItem()
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Envelope',
      'Price watch',
    ])
    expect(screen.getByRole('tab', { name: 'Envelope' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('Available this month')).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: 'Weekly' })).not.toBeInTheDocument()
    for (const name of ['Jane’s priority', 'Edit', 'Delete']) {
      expect(screen.getByRole('button', { name })).toHaveTextContent('')
    }
  })

  it('a bought item has no price watch, and one panel needs no tabs', () => {
    openItem(makeWish({ ...poles, status: 'bought', bought_on: '2026-12-05' }))
    expect(screen.queryAllByRole('tab')).toEqual([])
    expect(screen.getByText('Available this month')).toBeInTheDocument()
  })

  // Only the chosen tab was drawn, so a centred dialog jumped at both edges
  // whenever the tabs differed in height. Every panel is drawn now, the
  // others hidden from sight, focus and screen readers.
  it('keeps the other tab drawn but hidden, so switching does not resize it', () => {
    openItem()
    const watch = screen.getByText('Check now', { exact: false }).closest('[inert]')
    expect(watch).not.toBeNull()
    expect(watch).toHaveAttribute('aria-hidden', 'true')
    openTab('Price watch')
    expect(screen.getByRole('radio', { name: 'Weekly' })).toBeInTheDocument()
    expect(screen.getByText('Available this month').closest('[inert]')).not.toBeNull()
  })

  it('shows its notes without opening anything', () => {
    openItem()
    expect(screen.queryByRole('tab', { name: 'Notes' })).not.toBeInTheDocument()
    expect(screen.getByText('Carbon').tagName).toBe('STRONG')
  })

  it('says how many, what one costs and what they all cost', () => {
    openItem(makeWish({ ...poles, price: 59.5, quantity: 2, total_now: 119 }))
    expect(screen.getByText('Each')).toBeInTheDocument()
    expect(screen.getByText('Total now')).toBeInTheDocument()
    expect(screen.getByLabelText('How many')).toHaveValue('2')
    fireEvent.click(screen.getByRole('button', { name: 'One more' }))
    expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', quantity: 3 })
  })

  it('a bought purchase points at its register row', () => {
    openItem(
      makeWish({
        ...poles,
        status: 'bought',
        bought_on: '2026-12-05',
        quantity: 2,
        transaction_id: 't1',
        transaction: {
          id: 't1',
          account_id: 'a1',
          on: '2026-12-05',
          amount: -119,
          payee: 'Trailhead Outfitters',
          account: 'Sapphire Visa',
        },
      })
    )
    const link = screen.getByRole('link', { name: /Trailhead Outfitters, \$-119 on 12-05/ })
    expect(link).toHaveAttribute('href', '/accounts/a1?highlight=t1')
  })

  it('marks it noticed when it opens', () => {
    openItem()
    expect(api.notice).toHaveBeenCalledWith('poles')
  })

  it('shows where it is from, the wait, the envelope and its notes', () => {
    openItem()
    expect(screen.getByRole('dialog', { name: 'Trekking poles' })).toBeInTheDocument()
    // The wait in parts, not one sentence to parse: how far past, then each
    // date under its own label.
    expect(screen.getByText('5 days past cool-off')).toBeInTheDocument()
    const facts = screen.getByText('Added').closest('dl')!
    expect(facts).toHaveTextContent('Added10-31Cool-off30 daysEnded11-30If bought nowWaited out')
    // The envelope's balance is a figure under the picker, without the
    // envelope's name again in a box that read as a second picker.
    expect(screen.getByText('Available this month').closest('div')).toHaveTextContent(
      /^Available this month\$420/
    )
    expect(screen.queryByText(/Hobbies holds \$/)).not.toBeInTheDocument()
    expect(screen.getByText('Borrowing a pair first.')).toBeInTheDocument()
    expect(screen.getByText('Carbon').tagName).toBe('STRONG')
  })

  // It said "Checked weekly, first tomorrow": a day the client made up. The
  // server schedules the check; the toast reads it off the saved item.
  it('an edit beside it is saved at once, with an undo that says what the server scheduled', () => {
    api.update.mockImplementation((_v, { onSuccess }) =>
      onSuccess({ ...poles, check_cadence: 'weekly', next_check_on: '2026-12-09' })
    )
    openItem()
    openTab('Price watch')
    fireEvent.click(screen.getByRole('radio', { name: 'Weekly' }))
    expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', check_cadence: 'weekly' })
    expect(notify).toHaveBeenCalledWith('Checked weekly · next check 12-09', 'latest')
  })

  // The item sent mark_kind none beside a cleared envelope: one of three
  // client copies of "a mark needs an envelope". The server clears it now.
  it('clearing the envelope sends only the envelope', () => {
    openItem(makeWish({ ...poles, mark_kind: 'drop_pct', mark_value: 10 }))
    fireEvent.click(screen.getByRole('button', { name: 'No envelope' }))
    expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', category_id: null })
  })

  // The boxes were seeded once: after an Undo the panel still showed the
  // undone mark, and the next time its box was left it wrote it back.
  it('the mark follows the served one when it changes under the panel', () => {
    const marked = makeWish({ ...poles, mark_kind: 'drop_pct', mark_value: 15 })
    const { rerender } = openItem(marked)
    openTab('Price watch')
    expect(screen.getByLabelText('Percent')).toHaveValue('15')
    const undone = makeWish({ ...poles, mark_kind: 'drop_pct', mark_value: 10 })
    rerender(detail(undone))
    const box = screen.getByLabelText('Percent')
    expect(box).toHaveValue('10')
    fireEvent.blur(box)
    expect(api.update).not.toHaveBeenCalled()
  })

  it('an edit to the mark not yet saved is kept when the served one changes', () => {
    const marked = makeWish({ ...poles, mark_kind: 'drop_pct', mark_value: 15 })
    const { rerender } = openItem(marked)
    openTab('Price watch')
    fireEvent.change(screen.getByLabelText('Percent'), { target: { value: '20' } })
    rerender(detail(makeWish({ ...poles, mark_kind: 'drop_pct', mark_value: 10 })))
    expect(screen.getByLabelText('Percent')).toHaveValue('20')
  })

  it('choosing a mark saves it with a value to start from', () => {
    openItem()
    openTab('Price watch')
    fireEvent.click(screen.getByRole('radio', { name: 'Drops by a percent or more' }))
    expect(api.update.mock.calls[0][0]).toEqual({
      id: 'poles',
      mark_kind: 'drop_pct',
      mark_value: 10,
    })
  })

  it('notes are edited in place and saved on Done', () => {
    openItem()
    typeNotes('Flick locks')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', notes: 'Flick locks' })
  })

  // Only Done saved: closing the dialog with the editor open dropped what
  // had been typed.
  describe('notes typed and not yet Done are saved on the way out', () => {
    it('closing the dialog', () => {
      const onClose = vi.fn()
      openItem(poles, { onClose })
      typeNotes('Flick locks')
      fireEvent.click(screen.getByRole('button', { name: /close/i }))
      expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', notes: 'Flick locks' })
      expect(onClose).toHaveBeenCalled()
    })

    it('another dialog', () => {
      const onEdit = vi.fn()
      openItem(poles, { onEdit })
      typeNotes('Flick locks')
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      expect(api.update).toHaveBeenCalledTimes(1)
      expect(onEdit).toHaveBeenCalled()
    })

    it('the dialog going away under it, once', () => {
      const { unmount } = openItem()
      typeNotes('Flick locks')
      unmount()
      expect(api.update).toHaveBeenCalledTimes(1)
      expect(api.update.mock.calls[0][0]).toEqual({ id: 'poles', notes: 'Flick locks' })
    })

    it('but nothing is sent when they did not change', () => {
      const { unmount } = openItem()
      fireEvent.click(screen.getByRole('button', { name: 'Edit notes' }))
      unmount()
      expect(api.update).not.toHaveBeenCalled()
    })
  })

  it('taking the priority says which one it took over from', () => {
    const desk = makeWish({ id: 'desk', name: 'Standing desk frame' })
    api.setPriority.mockImplementation((_v, { onSuccess }) =>
      onSuccess({ item: { ...poles, is_priority: true }, replaced: desk })
    )
    const { rerender } = openItem()
    const flag = screen.getByRole('button', { name: 'Jane’s priority' })
    expect(flag).toHaveAttribute('aria-pressed', 'false')
    expect(flag).toHaveTextContent('')
    fireEvent.click(flag)
    expect(api.setPriority.mock.calls[0][0]).toEqual({ id: 'poles', on: true })
    const now = { ...poles, is_priority: true }
    rerender(detail(now))
    expect(screen.getByRole('button', { name: 'Jane’s priority' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByText('Replaced Standing desk frame')).toBeInTheDocument()
  })

  it('delete asks first, then has an undo', async () => {
    confirm.mockResolvedValue(true)
    api.del.mockImplementation((_id, { onSuccess }) => onSuccess())
    const onClose = vi.fn()
    openItem(poles, { onClose })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    })
    expect(confirm).toHaveBeenCalled()
    expect(api.del).toHaveBeenCalledWith('poles', expect.anything())
    expect(notify).toHaveBeenCalledWith('Deleted Trekking poles', 'latest')
    expect(onClose).toHaveBeenCalled()
  })

  // The priority sharing the envelope was a paragraph ("Ultralight tent
  // ($389.00) is the household's priority and comes out of Hobbies too.
  // Buying this first would leave $31.00 toward it.") with three facts in it.
  it('a priority sharing the envelope is labelled values, with whose it is as a badge', () => {
    const tent = makeWish({ id: 'tent', name: 'Ultralight tent', owner_user_id: null })
    const wish = makeWish({
      ...poles,
      priority_share: {
        item_id: 'tent',
        name: 'Ultralight tent',
        price: 389,
        available: 420,
        left_after: 31,
      },
    })
    render(
      <ItemDetail
        budgetId="b1"
        wish={wish}
        wishlist={wishlist([wish, tent])}
        members={MEMBERS}
        onClose={vi.fn()}
        onEdit={vi.fn()}
        onBought={vi.fn()}
        onLetGo={vi.fn()}
        onPutBack={vi.fn()}
      />
    )
    const list = screen.getByText('Available this month').closest('dl')!
    expect(list).toHaveTextContent(
      'Available this month$420Shared withUltralight tent · $389Household’s priorityLeft for it after this$31'
    )
    expect(screen.queryByText(/comes out of .* too/)).not.toBeInTheDocument()
  })

  it('a priority the item would leave short says by how much', () => {
    const wish = makeWish({
      ...poles,
      priority_share: {
        item_id: 'tent',
        name: 'Ultralight tent',
        price: 389,
        available: 420,
        left_after: -88,
      },
    })
    openItem(wish)
    expect(screen.getByText('Short for it after this').closest('div')).toHaveTextContent(
      'Short for it after this$88'
    )
  })

  it('a bought or let-go item says how it ended as labelled values', () => {
    openItem(makeWish({ ...poles, status: 'bought', bought_on: '2026-12-05', paid: 109 }))
    expect(screen.getByText('Paid').closest('dl')).toHaveTextContent(
      'Bought2026-12-05Wait—Paid$109'
    )
  })

  it('a let-go item offers Put it back instead of the ways to end it', () => {
    const onPutBack = vi.fn()
    openItem(makeWish({ ...poles, status: 'let_go', let_go_on: '2026-12-05' }), { onPutBack })
    expect(screen.queryByRole('button', { name: 'I bought it' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Put it back' }))
    expect(onPutBack).toHaveBeenCalled()
  })

  describe('its price watch', () => {
    const watched = makeWish({
      ...poles,
      url: 'https://trailhead.example/poles',
      check_cadence: 'weekly',
      next_check_on: '2026-12-09',
    })
    const reading = (source: string, seen_at: string) => ({
      id: `r-${source}`,
      source,
      seen_at,
      seen_on: null,
      price: 119,
      currency: 'USD',
      title: null,
      note: null,
      via: 'direct',
      has_picture: false,
      user_id: null,
    })

    it('says when it was last read and when it is read next', () => {
      // A price typed by hand is not a check: the line counts page readings only.
      api.readings = [
        reading('hand', '2026-12-04T10:00:00Z'),
        reading('check', '2026-12-02T09:40:00Z'),
      ]
      openItem(watched)
      openTab('Price watch')
      expect(screen.getByText('Checked 12-02 · next check 12-09')).toBeInTheDocument()
    })

    it('a check that could not read the page says so quietly, with Try again', () => {
      openItem({ ...watched, last_check_error: 'That page could not be loaded.' })
      openTab('Price watch')
      expect(
        screen.getByText('The last check couldn’t read its page: That page could not be loaded.')
      ).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(api.check).toHaveBeenCalledWith({ id: 'poles' }, expect.anything())
    })

    it('with link reading off, says where to turn it on and reads nothing', () => {
      render(
        <MemoryRouter>
          <ItemDetail
            budgetId="b1"
            wish={{ ...watched, last_check_error: 'It did not answer.' }}
            wishlist={{ ...wishlist([watched]), reads_links: false }}
            members={MEMBERS}
            onClose={vi.fn()}
            onEdit={vi.fn()}
            onBought={vi.fn()}
            onLetGo={vi.fn()}
            onPutBack={vi.fn()}
          />
        </MemoryRouter>
      )
      openTab('Price watch')
      expect(screen.getByRole('link', { name: 'turn it on in System → AI' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Check now/ })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    })
  })

  // The detail offered Put it back on a bought item too, and the server
  // refused it with a 409: only a let-go item comes back.
  it('a bought item offers no way back', () => {
    openItem(makeWish({ ...poles, status: 'bought', bought_on: '2026-12-05', paid: 109 }))
    expect(screen.queryByRole('button', { name: 'Put it back' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Let it go' })).not.toBeInTheDocument()
  })
})

describe('Wishlist tags', () => {
  const tags = [
    { id: 't-out', name: 'Outdoors', wanted: 2, bought: 3, let_go: 0 },
    { id: 't-camp', name: 'Camping trip', wanted: 1, bought: 0, let_go: 0 },
  ]

  function openTags() {
    return render(<TagsDialog budgetId="b1" tags={tags} maxTag={40} onClose={vi.fn()} />)
  }

  it('lists each tag with what carries it', () => {
    openTags()
    expect(screen.getByText('2 wanted · 3 bought')).toBeInTheDocument()
    expect(screen.getByText('1 wanted')).toBeInTheDocument()
  })

  it('renames, merges and deletes, each with an undo', () => {
    api.renameTag.mockImplementation((_v, { onSuccess }) => onSuccess())
    api.mergeTag.mockImplementation((_v, { onSuccess }) => onSuccess())
    api.deleteTag.mockImplementation((_v, { onSuccess }) => onSuccess())
    openTags()
    const camping = screen.getByText('Camping trip').closest('li')!

    fireEvent.click(within(camping).getByRole('button', { name: 'Rename Camping trip' }))
    fireEvent.change(within(camping).getByRole('textbox'), { target: { value: 'Camping' } })
    fireEvent.click(within(camping).getByRole('button', { name: 'Rename' }))
    expect(api.renameTag.mock.calls[0][0]).toEqual({ id: 't-camp', name: 'Camping' })
    expect(notify).toHaveBeenLastCalledWith('Renamed Camping trip to Camping', 'latest')

    fireEvent.click(within(camping).getByRole('button', { name: 'Merge Camping trip' }))
    expect(within(camping).getByLabelText('Move its items into')).toHaveValue('t-out')
    fireEvent.click(within(camping).getAllByRole('button', { name: 'Merge' }).at(-1)!)
    expect(api.mergeTag.mock.calls[0][0]).toEqual({ id: 't-camp', into: 't-out' })
    expect(notify).toHaveBeenLastCalledWith('Merged Camping trip into Outdoors', 'latest')

    fireEvent.click(within(camping).getByRole('button', { name: 'Delete Camping trip' }))
    expect(api.deleteTag.mock.calls[0][0]).toBe('t-camp')
    expect(notify).toHaveBeenLastCalledWith('Deleted the tag Camping trip', 'latest')
  })

  // Every row's icons were named "Rename", "Merge" and "Delete": a screen
  // reader's list of buttons could not say which tag each one was for.
  it('names each row’s icon buttons with its tag', () => {
    openTags()
    for (const tag of ['Outdoors', 'Camping trip']) {
      for (const verb of ['Rename', 'Merge', 'Delete']) {
        expect(screen.getByRole('button', { name: `${verb} ${tag}` })).toBeInTheDocument()
      }
    }
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('adds a new tag', () => {
    api.createTag.mockImplementation((_name, { onSuccess }) =>
      onSuccess({ id: 't-new', name: 'Kitchen' })
    )
    openTags()
    fireEvent.change(screen.getByLabelText('New tag'), { target: { value: 'Kitchen' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
    expect(api.createTag.mock.calls[0][0]).toBe('Kitchen')
    expect(notify).toHaveBeenCalledWith('Added the tag Kitchen', 'latest')
  })
})
