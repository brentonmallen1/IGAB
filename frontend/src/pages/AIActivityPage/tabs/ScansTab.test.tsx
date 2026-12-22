/**
 * A scan row says where its transaction was filed.
 *
 * It used to show the model's reason and nothing about the category the
 * row was actually in, so an uncategorized row read the same as one filed
 * where the reason said. The row now names the filed category (served:
 * `transaction_category_id`), names the model's pick beside it when the two
 * differ, and lets a row still waiting for approval be re-filed without
 * approving it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { AIJob } from '../../../api/aiJobs'
import type { Category, CategoryGroup } from '../../../types'
import { makeCategory, makeCategoryGroup } from '../../../test-utils/factories'

const h = vi.hoisted(() => ({
  update: vi.fn(),
  approve: vi.fn(),
  waiting: [] as unknown[],
  history: [] as unknown[],
  categories: [] as unknown[],
  groups: [] as unknown[],
  splitLines: {} as Record<string, unknown[]>,
  splitAsked: [] as string[][],
  addViews: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: h.toastError } }))

vi.mock('../../../api/aiJobs', () => ({
  useAIJobs: (_budgetId: string, opts: { needsReview?: boolean }) => {
    const jobs = opts.needsReview ? h.waiting : h.history
    return { isLoading: false, data: { jobs, total_count: jobs.length } }
  },
  useAIJobCounts: () => ({ data: { active: 0, needsReview: h.waiting.length } }),
  useDeleteAIJob: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReprocessAIJob: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePlaceReceipt: () => ({ mutate: vi.fn(), isPending: false }),
  useAddReceiptViews: () => ({ mutateAsync: h.addViews, isPending: false }),
}))
vi.mock('../../../api/attachments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/attachments')>()),
  useAttachmentUrl: () => ({ data: 'blob:receipt' }),
}))
vi.mock('../../../components/attachments/Lightbox', () => ({
  AttachmentLightbox: (props: {
    attachment: { id: string }
    hasNext?: boolean
    onNext?: () => void
  }) => (
    <div data-testid="viewer">
      {props.attachment.id}
      {props.hasNext && (
        <button data-raw-control="row" type="button" onClick={props.onNext}>
          Next
        </button>
      )}
    </div>
  ),
}))
vi.mock('../../../api/transactions', () => ({
  useBulkApprove: () => ({ mutateAsync: h.approve, isPending: false }),
  useUpdateTransaction: () => ({ mutate: h.update, isPending: false }),
  useSplitLinesFor: (_budgetId: string, ids: string[]) => {
    h.splitAsked.push([...ids])
    return { data: h.splitLines }
  },
}))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: h.categories }),
  useCategoryGroups: () => ({ data: h.groups }),
}))
vi.mock('../../../api/accounts', () => ({
  useAccounts: () => ({
    data: [{ id: 'acc-1', name: 'Harborstone Checking', on_budget: true, is_closed: false }],
  }),
}))
vi.mock('../../../hooks/useAccountMove', () => ({ useAccountMove: () => vi.fn() }))
vi.mock('../../../components/ai/CardEndingNotice', () => ({ CardEndingNotice: () => null }))
vi.mock('../../../hooks/useCategoryAvailable', () => ({
  useCategoryAvailable: () => ({
    balances: new Map(),
    hintOf: () => undefined,
    hintFor: () => undefined,
    readyToAssignHint: undefined,
    readServerBalance: async () => null,
  }),
}))
vi.mock('../../../hooks/useFormatters', () => ({
  useFormatters: () => ({
    formatMoney: (n: number) => `$${Math.abs(n).toFixed(2)}`,
    formatDateTime: () => 'Sep 20, 10:00',
  }),
}))

import { ScansTab } from './ScansTab'

const GROUPS: CategoryGroup[] = [
  makeCategoryGroup({ id: 'everyday', name: 'Everyday' }),
  makeCategoryGroup({ id: 'household', name: 'Household' }),
  makeCategoryGroup({ id: 'holidays', name: 'Holidays' }),
  makeCategoryGroup({ id: 'cards', name: 'Credit Card Payments' }),
]
const CATEGORIES: Category[] = [
  makeCategory({ id: 'groceries', name: 'Groceries', category_group_id: 'everyday' }),
  makeCategory({ id: 'dining', name: 'Dining Out', category_group_id: 'everyday' }),
  makeCategory({ id: 'gifts-home', name: 'Gifts', category_group_id: 'household' }),
  makeCategory({ id: 'gifts-hols', name: 'Gifts', category_group_id: 'holidays' }),
  makeCategory({
    id: 'sapphire',
    name: 'Sapphire Visa',
    category_group_id: 'cards',
    linked_account_id: 'acc-card',
    is_assignable: false,
    is_categorizable: false,
  }),
]

function scan(over: Partial<AIJob> = {}, pick: string | null = 'Groceries'): AIJob {
  return {
    id: 'job-1',
    budget_id: 'b1',
    kind: 'receipt',
    status: 'done',
    payload: { account_id: 'acc-1' },
    result: {
      draft: {
        payee: 'Corner Market',
        amount: '-12.50',
        date: '2026-09-20',
        category: pick,
        memo: null,
        confidence: 0.9,
      },
    },
    error: null,
    model: 'gemma4',
    attempts: 1,
    max_attempts: 3,
    transaction_id: 'txn-1',
    transaction_removed: false,
    needs_review: true,
    transaction_account_id: 'acc-1',
    transaction_category_id: 'groceries',
    transaction_date: '2026-08-02',
    transaction_is_split: false,
    card_ending_account_id: null,
    bank_match: null,
    attachment_ids: [],
    views_left: 3,
    created_at: '2026-09-20T10:00:00Z',
    started_at: null,
    finished_at: null,
    ...over,
  }
}

function renderTab({ waiting = [], history = [] }: { waiting?: AIJob[]; history?: AIJob[] }) {
  h.waiting = waiting
  h.history = history
  return render(
    <MemoryRouter>
      <ScansTab budgetId="b1" />
    </MemoryRouter>
  )
}

function row() {
  return screen.getByText('Corner Market').closest('.ai-activity__row') as HTMLElement
}

beforeEach(() => {
  h.update.mockClear()
  h.approve.mockClear()
  h.categories = CATEGORIES
  h.groups = GROUPS
})

describe('the category a scan is filed in', () => {
  it('names the category the row is in', () => {
    renderTab({ waiting: [scan()] })
    expect(within(row()).getByRole('button', { name: 'Groceries' })).toBeTruthy()
    expect(within(row()).queryByText(/AI suggested/)).toBeNull()
  })

  it('says what the AI suggested when the row is filed somewhere else', () => {
    renderTab({ waiting: [scan({ transaction_category_id: 'dining' })] })
    expect(within(row()).getByRole('button', { name: 'Dining Out' })).toBeTruthy()
    expect(within(row()).getByText('AI suggested Groceries')).toBeTruthy()
  })

  it('reads a group-qualified pick as the category it names', () => {
    // "Gifts" is in two groups, so the model's pick arrives qualified.
    renderTab({ waiting: [scan({ transaction_category_id: 'gifts-home' }, 'Gifts (Household)')] })
    expect(within(row()).queryByText(/AI suggested/)).toBeNull()
  })

  it('names the other same-named category as a different pick', () => {
    renderTab({ waiting: [scan({ transaction_category_id: 'gifts-home' }, 'Gifts (Holidays)')] })
    expect(within(row()).getByText('AI suggested Gifts (Holidays)')).toBeTruthy()
  })

  it('names the pick beside a row left uncategorized', () => {
    renderTab({ waiting: [scan({ transaction_category_id: null })] })
    expect(within(row()).getByRole('button', { name: 'Uncategorized' })).toBeTruthy()
    expect(within(row()).getByText('AI suggested Groceries')).toBeTruthy()
  })

  it('reads a split as Split, with no picker, and keeps its Edit link', () => {
    renderTab({
      waiting: [scan({ transaction_category_id: null, transaction_is_split: true })],
    })
    const r = within(row())
    expect(r.getByText('Split')).toBeTruthy()
    expect(r.queryByRole('button', { name: 'Split' })).toBeNull()
    expect(r.queryByRole('button', { name: 'Uncategorized' })).toBeNull()
    expect(r.getByRole('button', { name: /Edit/ })).toBeTruthy()
  })

  it('shows no category for a scan with no row yet', () => {
    renderTab({
      waiting: [
        scan({
          status: 'queued',
          transaction_id: null,
          transaction_account_id: null,
          transaction_category_id: null,
          needs_review: false,
        }),
      ],
    })
    expect(within(row()).queryByText('Uncategorized')).toBeNull()
    expect(within(row()).queryByText('Groceries')).toBeNull()
  })
})

describe('changing it while the scan waits', () => {
  it('offers the picker only while the row waits for approval', () => {
    renderTab({ history: [scan({ needs_review: false })] })
    fireEvent.click(screen.getByRole('button', { name: /History/ }))
    // Named, but read-only: an approved row is edited in its register.
    expect(within(row()).getByText('Groceries')).toBeTruthy()
    expect(within(row()).queryByRole('button', { name: 'Groceries' })).toBeNull()
  })

  it('files the row in the picked category and does not approve it', () => {
    renderTab({ waiting: [scan()] })
    fireEvent.click(within(row()).getByRole('button', { name: 'Groceries' }))
    expect(screen.getByRole('combobox', { name: 'File in category' })).toBeTruthy()
    // Combobox options select on mousedown.
    fireEvent.mouseDown(screen.getByText('Dining Out'))
    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.update.mock.calls[0][0]).toEqual({ id: 'txn-1', category_id: 'dining' })
    expect(h.approve).not.toHaveBeenCalled()
  })

  it('offers only what a row may be filed to', () => {
    renderTab({ waiting: [scan()] })
    fireEvent.click(within(row()).getByRole('button', { name: 'Groceries' }))
    // The card's envelope is in the category list and is never offered.
    expect(screen.queryByText('Sapphire Visa')).toBeNull()
    expect(screen.getByText('Dining Out')).toBeTruthy()
  })

  it('writes nothing when the current category is picked again', () => {
    // A no-op write would still land on the undo stack, in front of real work.
    renderTab({ waiting: [scan({ transaction_category_id: 'dining' })] })
    fireEvent.click(within(row()).getByRole('button', { name: 'Dining Out' }))
    const options = screen.getAllByText('Dining Out')
    fireEvent.mouseDown(options[options.length - 1])
    expect(h.update).not.toHaveBeenCalled()
  })
})

describe('a scan’s split', () => {
  beforeEach(() => {
    h.categories = CATEGORIES
    h.groups = GROUPS
    h.splitAsked = []
  })

  it('lists the lines of a split row as they stand, from one request for the list', () => {
    h.splitLines = {
      'txn-1': [
        { id: 'l1', category_id: 'groceries', amount: -4.5 },
        { id: 'l2', category_id: 'dining', amount: -8 },
      ],
    }
    renderTab({ waiting: [scan({ transaction_is_split: true, transaction_category_id: null })] })
    const split = row().querySelector('.ai-activity__split') as HTMLElement
    expect(split.className).toContain('ai-activity__split--filed')
    expect(within(split).getByText('Split 2 ways')).toBeTruthy()
    expect(within(split).getByText('Groceries')).toBeTruthy()
    expect(within(split).getByText('$8.00')).toBeTruthy()
    expect(h.splitAsked).toContainEqual(['txn-1'])
  })

  it('shows a split the model read but the row did not take', () => {
    h.splitLines = {}
    const job = scan()
    job.result = {
      ...job.result,
      suggested_split: [
        { category: 'Groceries', amount: '-4.50' },
        { category: 'Dining Out', amount: '-8.00' },
      ],
    }
    renderTab({ waiting: [job] })
    const split = row().querySelector('.ai-activity__split') as HTMLElement
    expect(within(split).getByText('AI suggested a split, not applied')).toBeTruthy()
    expect(within(split).getByText('Dining Out')).toBeTruthy()
  })

  it('says nothing about a split on a row that has none', () => {
    h.splitLines = {}
    renderTab({ waiting: [scan()] })
    expect(row().querySelector('.ai-activity__split')).toBeNull()
  })
})

describe('another photo of the receipt', () => {
  beforeEach(() => {
    h.addViews.mockReset()
  })

  it('reads a picked photo with the ones the scan already has', async () => {
    renderTab({ history: [scan({ needs_review: false, attachment_ids: ['att-1'] })] })
    fireEvent.click(screen.getByRole('button', { name: /History/ }))
    const photo = new File(['x'], 'back.jpg', { type: 'image/jpeg' })
    fireEvent.change(within(row()).getByLabelText('Another photo of this receipt'), {
      target: { files: [photo] },
    })
    await vi.waitFor(() =>
      expect(h.addViews).toHaveBeenCalledWith({ jobId: 'job-1', files: [photo] })
    )
    expect(h.addViews.mock.calls[0][0].files[0].name).toBe('back.jpg')
  })

  it('is not offered when the server says the scan takes no more', () => {
    // An unplaced scan's photos are only staged — none on a row — and it
    // can still be full. Counting attachment_ids offered it, and every
    // pick was refused.
    renderTab({
      waiting: [
        scan({ status: 'unplaced', transaction_id: null, attachment_ids: [], views_left: 0 }),
      ],
    })
    expect(within(row()).queryByRole('button', { name: 'Add a photo' })).toBeNull()
  })

  it('is offered while the scan takes more', () => {
    renderTab({ waiting: [scan({ attachment_ids: ['att-1', 'att-2', 'att-3'], views_left: 1 })] })
    expect(within(row()).getByRole('button', { name: 'Add a photo' })).toBeTruthy()
    const input = within(row()).getByLabelText('Another photo of this receipt') as HTMLInputElement
    expect(input.multiple).toBe(false)
  })

  it('sends no more photos than the scan takes', async () => {
    renderTab({ waiting: [scan({ attachment_ids: ['att-1', 'att-2'], views_left: 2 })] })
    const picked = ['a', 'b', 'c'].map((n) => new File(['x'], `${n}.jpg`, { type: 'image/jpeg' }))
    fireEvent.change(within(row()).getByLabelText('Another photo of this receipt'), {
      target: { files: picked },
    })
    await vi.waitFor(() => expect(h.toastError).toHaveBeenCalled())
    expect(h.addViews).not.toHaveBeenCalled()
  })

  it('counts the photos on the thumbnail and steps through them in the viewer', () => {
    renderTab({ waiting: [scan({ attachment_ids: ['att-1', 'att-2'] })] })
    fireEvent.click(within(row()).getByRole('button', { name: 'View receipt images (2 photos)' }))
    expect(screen.getByTestId('viewer').textContent).toContain('att-1')
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByTestId('viewer').textContent).toContain('att-2')
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  })
})
