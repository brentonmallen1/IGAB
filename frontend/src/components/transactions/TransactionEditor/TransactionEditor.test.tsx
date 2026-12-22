/**
 * Money-critical tests for the transaction editor: outflow/inflow signing,
 * the future-overspend confirm gate (B1), edit reversals, and split-mode
 * integer-cents validation gating the submit button.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const createMutate = vi.hoisted(() => vi.fn(() => Promise.resolve({ id: 'new-txn' })))
// Typed payload: the transfer tests assert on the ORDER and content of two
// separate PATCHes (break, then edit), so the calls must stay inspectable.
const updateMutate = vi.hoisted(() =>
  vi.fn((_payload: Record<string, unknown>) => Promise.resolve({ changed: true }))
)
/** The confirm sheet's answer; the break-a-transfer question goes through it. */
const confirmAsk = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
vi.mock('../../../stores/confirmStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../stores/confirmStore')>()),
  confirmAsync: confirmAsk,
}))
const deleteMutate = vi.hoisted(() => vi.fn(() => Promise.resolve()))
const convertMutate = vi.hoisted(() => vi.fn(() => Promise.resolve({})))
const replaceSplitsMutate = vi.hoisted(() => vi.fn(() => Promise.resolve({})))
const confirmOverspend = vi.hoisted(() => vi.fn(() => Promise.resolve(true)))
const toastError = vi.hoisted(() => vi.fn())

const toastPlain = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({
  default: Object.assign(toastPlain, { error: toastError, success: vi.fn() }),
}))

const GROUPS = vi.hoisted(() => [{ id: 'g1', name: 'Everyday', is_archived: false }])
const CATEGORIES = vi.hoisted(() => [
  {
    id: 'cat-1',
    category_group_id: 'g1',
    name: 'Groceries',
    is_archived: false,
    linked_account_id: null,
    linked_liability_id: null,
    is_assignable: true,
    is_fundable: true,
    is_categorizable: true,
  },
  {
    id: 'cat-2',
    category_group_id: 'g1',
    name: 'Fun',
    is_archived: false,
    linked_account_id: null,
    linked_liability_id: null,
    is_assignable: true,
    is_fundable: true,
    is_categorizable: true,
  },
])
const ACCOUNTS = vi.hoisted(() => [
  { id: 'acc-1', name: 'Checking', on_budget: true, is_closed: false },
  { id: 'acc-2', name: 'Savings', on_budget: true, is_closed: false },
  { id: 'acc-3', name: 'Vacation Fund', on_budget: true, is_closed: false },
  { id: 'acc-4', name: 'Cascade Point Brokerage', on_budget: false, is_closed: false },
  // Closed: offered by no picker, except to a row that already sits in it.
  { id: 'acc-9', name: 'Old Savings', on_budget: true, is_closed: true },
])

let classificationData: unknown = undefined
/** What `usePayees` serves. Empty unless a test needs payees to pick. */
let payeesData: unknown[] = []
/** Rows in the target account that could be a transfer's far leg. */
let transferCandidates: unknown[] = []
/** The lines `useTransactionSplits` serves — set by the tests that open a
 *  row that is already a split. */
let splitLines: unknown[] | undefined

/** What `useSimilarTransactions` serves: the possible-duplicate list. */
let similarData: unknown[] = []
/** The budget's currency and number format, as the FormatProvider serves them. */
const formatSettings = vi.hoisted(() => ({
  current: {
    currencyCode: 'USD',
    numberFormat: 'comma_dot' as const,
    dateFormat: 'mdy' as const,
    timeFormat: '12h' as const,
  } as Record<string, string>,
}))
vi.mock('../../../contexts/FormatContext', () => ({
  useFormatSettings: () => formatSettings.current,
}))

vi.mock('../../../api/transactions', () => ({
  useCreateTransaction: () => ({ mutateAsync: createMutate, isPending: false }),
  useUpdateTransaction: () => ({ mutateAsync: updateMutate, isPending: false }),
  useDeleteTransaction: () => ({ mutateAsync: deleteMutate, isPending: false }),
  useConvertToSplit: () => ({ mutateAsync: convertMutate, isPending: false }),
  useReplaceSplits: () => ({ mutateAsync: replaceSplitsMutate, isPending: false }),
  useTransactionSplits: () => ({ data: splitLines }),
  useTransaction: () => ({ data: undefined }),
  usePayees: () => ({ data: payeesData }),
  useSimilarTransactions: () => ({ data: similarData }),
  useTransactionClassification: () => ({ data: classificationData }),
  useTransferCandidates: () => ({ data: transferCandidates }),
}))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: CATEGORIES }),
  useCategoryGroups: () => ({ data: GROUPS }),
  useRecentPayeeForCategory: () => ({ data: undefined }),
}))
vi.mock('../../../api/accounts', () => ({ useAccounts: () => ({ data: ACCOUNTS }) }))
/** The server's category guess; undefined is "not answered yet". */
const guess = vi.hoisted(() => ({
  fn: (_payeeId: string | null, _cents: number | null): string | null | undefined => undefined,
}))
vi.mock('../../../api/payees', () => ({
  usePayeeCategoryGuess: (
    _budget: string | null,
    payeeId: string | null,
    cents: number | null
  ) => ({
    data: payeeId && cents !== null ? guess.fn(payeeId, cents) : undefined,
  }),
}))
vi.mock('../../../api/ai', () => ({
  useAIStatus: () => ({ data: { available: false } }),
  useSuggestCategory: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('../../../api/aiJobs', () => ({
  useSubmitReceipt: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useReprocessAIJob: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../../api/attachments', () => ({
  ATTACHMENT_ACCEPT: 'image/*,application/pdf',
  isAttachableFile: () => true,
}))
vi.mock('../../../hooks/useCategoryAvailable', () => ({
  useCategoryAvailable: () => ({
    balances: new Map(),
    hintOf: () => undefined,
    hintFor: () => undefined,
    readyToAssignHint: undefined,
    readServerBalance: async () => null,
  }),
}))
vi.mock('../../../api/budgets', () => ({ confirmFutureOverspend: confirmOverspend }))
vi.mock('../../attachments/AttachmentPanel', () => ({ AttachmentPanel: () => null }))
// A marker, so the review tests can see which form the receipt takes.
vi.mock('../../ai/ReceiptPane', () => ({
  ReceiptPane: ({ compact }: { compact?: boolean }) => (
    <div data-testid={compact ? 'receipt-button' : 'receipt-pane'} />
  ),
}))
vi.mock('../../ai/CardEndingNotice', () => ({ CardEndingNotice: () => null }))
// The form is its own suite's (NLEntryForm.test); here it reports what the
// editor handed it and lets a test press Send.
const nlForm = vi.hoisted(() => ({ accountId: undefined as string | null | undefined }))
vi.mock('../../ai/NLEntryForm', () => ({
  NLEntryForm: ({ accountId, onQueued }: { accountId: string | null; onQueued: () => void }) => {
    nlForm.accountId = accountId
    return (
      <button type="button" onClick={onQueued}>
        Send
      </button>
    )
  },
}))
vi.mock('./ReceiptScanTab', () => ({ ReceiptScanTab: () => <div data-testid="scan-tab" /> }))
const media = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../../hooks/useMediaQuery', () => ({ useIsMobile: () => media.mobile }))
vi.mock('../../../hooks/useHistoryDismissable', () => ({ useHistoryDismissable: () => {} }))

import { TransactionEditor } from './TransactionEditor'
import type { Transaction } from '../../../types'
import type { AIJob } from '../../../api/aiJobs'
import { splitField } from '../SplitSheet/splitSheetTestUtils'
import { makeTransaction } from '../../../test-utils/factories'
import { useAppStore } from '../../../stores/appStore'

function renderEditor(props: Partial<Parameters<typeof TransactionEditor>[0]> = {}) {
  // The api/* hooks are mocked, but useToastUndo reaches the real
  // useQueryClient — without a provider every render in this file throws
  // before a single assertion runs.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <TransactionEditor
          budgetId="b1"
          accountId="acc-1"
          transaction={null}
          onClose={vi.fn()}
          {...props}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function amountInputs() {
  // Non-split mode renders exactly two 0.00 inputs: [outflow, inflow]
  return screen.getAllByPlaceholderText('0.00')
}

function submitButton(name = 'Add') {
  return screen.getByRole('button', { name })
}

/**
 * Category and account are picked through PickerField, not a native <select>: focus
 * opens the portalled listbox, typing filters it, and options commit on
 * mousedown (so the input never blurs first).
 */
function pickOption(name: string, label = 'Category', index = 0) {
  const input = screen.getAllByRole('combobox', { name: label })[index]
  fireEvent.focus(input)
  fireEvent.change(input, { target: { value: name } })
  const option = screen.getAllByRole('option', { name }).at(-1)!
  fireEvent.mouseDown(option)
}

function setDate(value: string) {
  const dateInput = document.querySelector('input[type="date"]')!
  fireEvent.change(dateInput, { target: { value } })
}

describe('TransactionEditor amount signing', () => {
  beforeEach(() => {
    createMutate.mockClear()
    updateMutate.mockClear()
    convertMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
  })

  it('saves an outflow as a negative amount', async () => {
    renderEditor()
    fireEvent.change(amountInputs()[0], { target: { value: '12.34' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: 'acc-1', amount: -12.34, approved: true })
    )
  })

  it('saves an inflow as a positive amount', async () => {
    renderEditor()
    fireEvent.change(amountInputs()[1], { target: { value: '250' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    expect(createMutate).toHaveBeenCalledWith(expect.objectContaining({ amount: 250 }))
  })

  it('typing an outflow clears the inflow — an amount can never be both', () => {
    renderEditor()
    const [outflow, inflow] = amountInputs()
    fireEvent.change(inflow, { target: { value: '5' } })
    fireEvent.change(outflow, { target: { value: '10' } })
    expect((inflow as HTMLInputElement).value).toBe('')
  })
})

describe('TransactionEditor future-overspend gate (B1)', () => {
  beforeEach(() => {
    createMutate.mockClear()
    updateMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
  })

  it('sends the categorized amount as a probe before saving', async () => {
    renderEditor()
    setDate('2030-01-15')
    pickOption('Groceries')
    fireEvent.change(amountInputs()[0], { target: { value: '50' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    expect(confirmOverspend).toHaveBeenCalledWith(
      'b1',
      [{ category_id: 'cat-1', date: '2030-01-15', amount_delta: -50 }],
      expect.any(Function)
    )
  })

  it('does not save when the user declines the warning', async () => {
    confirmOverspend.mockImplementation(() => Promise.resolve(false))
    renderEditor()
    pickOption('Groceries')
    fireEvent.change(amountInputs()[0], { target: { value: '50' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(confirmOverspend).toHaveBeenCalled())
    expect(createMutate).not.toHaveBeenCalled()
  })

  it('includes a reversal probe when editing, so only the net change counts', async () => {
    const txn = makeTransaction({
      id: 't1',
      account_id: 'acc-1',
      date: '2030-01-10',
      amount: -20,
      category_id: 'cat-1',
      payee_id: null,
      memo: null,
      cleared: 'uncleared',
      transfer_id: null,
    })
    renderEditor({ transaction: txn, accountId: null })

    fireEvent.change(amountInputs()[0], { target: { value: '50' } })
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(confirmOverspend).toHaveBeenCalledWith(
      'b1',
      [
        { category_id: 'cat-1', date: '2030-01-10', amount_delta: -50 },
        { category_id: 'cat-1', date: '2030-01-10', amount_delta: 20 },
      ],
      expect.any(Function)
    )
  })
})

describe('TransactionEditor split-mode validation', () => {
  beforeEach(() => {
    createMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
  })

  function enterSplitMode() {
    fireEvent.click(screen.getByTitle('Split this transaction'))
  }

  it('disables submit until splits sum to the total in integer cents with categories', async () => {
    renderEditor()
    fireEvent.change(amountInputs()[0], { target: { value: '1.10' } })
    enterSplitMode()

    expect(submitButton()).toBeDisabled()

    const splitAmounts = screen
      .getAllByPlaceholderText('0.00')
      .filter((el) => el.classList.contains('txn-editor__split-amount'))

    fireEvent.change(splitAmounts[0], { target: { value: '1.00' } })
    fireEvent.change(splitAmounts[1], { target: { value: '0.10' } })
    expect(screen.getByText('Fully assigned')).toBeInTheDocument()
    // Amounts right but categories missing — still blocked
    expect(submitButton()).toBeDisabled()

    // Two split rows, one category picker each
    pickOption('Groceries', 'Split category', 0)
    pickOption('Fun', 'Split category', 1)
    expect(submitButton()).toBeEnabled()

    fireEvent.click(submitButton())
    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: -1.1,
        splits: [
          expect.objectContaining({ amount: -1, category_id: 'cat-1' }),
          expect.objectContaining({ amount: -0.1, category_id: 'cat-2' }),
        ],
      })
    )
  })
})

/**
 * An amount the editor could not read used to be saved as zero.
 *
 * `parseAmountExpressionInput(x) || 0` folded "nothing typed" and "not a
 * number" into the same answer, and Save was never gated on the amount at
 * all — so an expression that never evaluated, or a minus typed into the
 * Outflow box, wrote $0.00. Over an existing row, that is a recorded amount
 * destroyed without a word.
 */
describe('TransactionEditor unreadable amount', () => {
  const row = makeTransaction({
    id: 't20',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -41.8,
    category_id: 'cat-1',
    payee_id: null,
    memo: null,
    cleared: 'uncleared',
    transfer_id: null,
    is_split: false,
    sync_id: null,
    parent_transaction_id: null,
  })

  beforeEach(() => {
    createMutate.mockClear()
    updateMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
  })

  it('says so, and will not write it, instead of booking zero', () => {
    renderEditor()
    fireEvent.change(amountInputs()[0], { target: { value: '12 +' } })

    expect(screen.getByText(/isn’t an amount yet/)).toBeInTheDocument()
    expect(submitButton()).toBeDisabled()

    fireEvent.click(submitButton())
    expect(createMutate).not.toHaveBeenCalled()
  })

  it('refuses a typed minus rather than zeroing the row it was typed into', () => {
    // The direction is which box you are in, so the parser rejects a sign.
    // It used to reject it into `|| 0`.
    renderEditor({ transaction: row })
    fireEvent.change(amountInputs()[0], { target: { value: '-5' } })

    expect(submitButton('Save')).toBeDisabled()
    fireEvent.click(submitButton('Save'))
    expect(updateMutate).not.toHaveBeenCalled()
  })

  it('leaves a $0 stub saveable, because zero is a real amount', () => {
    // The receipt worker files one when a scan exhausts its retries; it is
    // reviewed to fix the payee, not the amount.
    renderEditor({ transaction: makeTransaction({ ...row, amount: 0 }) })
    expect(screen.queryByText(/isn’t an amount yet/)).toBeNull()
    expect(submitButton('Save')).toBeEnabled()
  })
})

describe('TransactionEditor classification note', () => {
  const savedTxn = makeTransaction({
    id: 't-1',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -500,
    category_id: 'cat-1',
    payee_id: null,
    memo: null,
    cleared: 'uncleared',
    transfer_id: null,
  })

  beforeEach(() => {
    classificationData = undefined
  })

  it('explains why a row counts the way it does', () => {
    classificationData = {
      activity_class: 'savings',
      label: 'Savings',
      reason: 'transfer_to_tracked_asset',
      explanation: 'it moves money to a tracked account you own',
    }
    renderEditor({ transaction: savedTxn, accountId: null })

    expect(screen.getByText(/Counts as/)).toBeInTheDocument()
    // The <strong> inside the sentence — "Savings" is also an account name
    // in the picker now, so the bare text would match twice.
    expect(document.querySelector('.txn-editor__classification strong')).toHaveTextContent(
      'Savings'
    )
    expect(screen.getByText(/moves money to a tracked account you own/)).toBeInTheDocument()
  })

  it('says nothing for an unsaved draft', () => {
    renderEditor({ transaction: null })
    expect(screen.queryByText(/Counts as/)).not.toBeInTheDocument()
  })
})

/**
 * The editor's size and layout come from the dialog tokens. It was a fixed
 * 520px column with the bank record, attachments and report note pinned
 * under the fields, so an edit scrolled on a screen with room to spare.
 */
describe('TransactionEditor layout', () => {
  const savedTxn = makeTransaction({ id: 't-1', account_id: 'acc-1', amount: -500 })
  const form = () => screen.getByRole('dialog')

  beforeEach(() => {
    classificationData = undefined
  })

  it('sizes a new entry md, its fields in one column in keyboard order', () => {
    renderEditor({ transaction: null })
    expect(form()).toHaveClass('dialog--md')
    expect(document.querySelector('.dialog-columns')).toBeNull()
  })

  it('sizes an edit lg, with what is known about the row beside the fields', () => {
    classificationData = {
      activity_class: 'spending',
      label: 'Spending',
      reason: 'category',
      explanation: 'it is filed to a spending category',
    }
    renderEditor({ transaction: savedTxn })
    expect(form()).toHaveClass('dialog--lg')
    const aside = screen.getByRole('complementary', { name: 'Details' })
    expect(aside).toContainElement(screen.getByRole('button', { name: /Receipts & attachments/ }))
    expect(aside).toContainElement(document.querySelector('.txn-editor__classification'))
    // The fields stay in the main column, ahead of the details.
    expect(aside).not.toContainElement(screen.getByLabelText('Memo'))
  })
})

/**
 * Repairing a transfer by hand. This control existed but did nothing: the
 * server dropped the field, and the editor never showed an existing
 * transfer's destination — so the one manual fix for an unpaired leg was
 * unreachable.
 */
describe('TransactionEditor transfers', () => {
  const linkedLeg = makeTransaction({
    id: 't-xfer',
    account_id: 'acc-1',
    date: '2026-08-20',
    amount: -500,
    category_id: null,
    payee_id: 'p-transfer',
    memo: null,
    cleared: 'uncleared',
    transfer_id: 't-far',
    counterpart_account_id: 'acc-2',
  })

  /** The importer's leftovers: transfer-shaped, but never linked. */
  const orphanLeg = makeTransaction({
    ...linkedLeg,
    id: 't-orphan',
    transfer_id: null,
  })

  beforeEach(() => {
    updateMutate.mockClear()
    transferCandidates = []
  })

  it('opens an existing transfer showing where it goes', () => {
    renderEditor({ transaction: linkedLeg })
    const select = screen.getByRole('combobox', { name: 'To account' })
    expect((select as HTMLInputElement).value).toBe('Savings')
  })

  it('treats an unpaired leg as a transfer too', () => {
    // transfer_id is null here — reading only that is what made the repair
    // path invisible on exactly the rows that needed it.
    renderEditor({ transaction: orphanLeg })
    expect(screen.getByRole('combobox', { name: 'To account' })).toBeInTheDocument()
  })

  it('refuses a transfer with no destination, and says why beside Save', async () => {
    // The destination picker was a `required` <select>; the combobox that
    // replaced it is not, so the save itself refuses — and never sends ''.
    const plainRow = makeTransaction({
      ...linkedLeg,
      id: 't-plain',
      transfer_id: null,
      counterpart_account_id: null,
      payee_id: null,
    })
    renderEditor({ transaction: plainRow })
    fireEvent.click(screen.getByLabelText('Transfer to account'))
    expect(screen.queryByRole('alert')).toBeNull()

    const save = submitButton('Save')
    expect(save).toBeEnabled()
    fireEvent.click(save)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pick the account this transfer goes to.'
    )
    expect(updateMutate).not.toHaveBeenCalled()

    pickOption('Savings', 'To account')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(submitButton('Save'))
    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't-plain', transfer_account_id: 'acc-2' })
    )
  })

  it('sends the new destination when retargeted', async () => {
    renderEditor({ transaction: linkedLeg })
    pickOption('Vacation Fund', 'To account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't-xfer', transfer_account_id: 'acc-3' })
    )
  })

  it('breaks the link as its own step when the toggle goes off', async () => {
    renderEditor({ transaction: linkedLeg })
    fireEvent.click(screen.getByLabelText('Transfer to account'))
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(2))
    // A linked leg's payee IS its destination, so the server refuses a payee
    // and a link instruction in one request — break first, then edit.
    expect(updateMutate.mock.calls[0][0]).toEqual({
      id: 't-xfer',
      transfer_account_id: null,
    })
    expect(updateMutate.mock.calls[1][0]).not.toHaveProperty('transfer_account_id')
  })

  it('asks which row is the far leg when more than one could be', async () => {
    transferCandidates = [
      {
        id: 'cand-1',
        date: '2026-08-20',
        amount: 500.0,
        memo: 'ACH credit',
        cleared: 'cleared',
      },
      { id: 'cand-2', date: '2026-08-20', amount: '500.00', memo: 'Deposit', cleared: 'uncleared' },
    ]
    renderEditor({ transaction: orphanLeg })

    expect(screen.getByText(/which transaction in savings/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /ACH credit/ }))
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ transfer_partner_transaction_id: 'cand-1' })
    )
  })

  it('holds Save until the partner question is answered', () => {
    // Found in review: submitting with the question unanswered sent a request
    // the server can only refuse — and the refusal was swallowed, so Save
    // just re-enabled with nothing saved and nothing said.
    transferCandidates = [
      {
        id: 'cand-1',
        date: '2026-08-20',
        amount: 500.0,
        memo: 'ACH credit',
        cleared: 'cleared',
      },
      { id: 'cand-2', date: '2026-08-20', amount: '500.00', memo: 'Deposit', cleared: 'uncleared' },
    ]
    renderEditor({ transaction: orphanLeg })

    expect(submitButton('Save')).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /ACH credit/ }))
    expect(submitButton('Save')).toBeEnabled()
  })

  it('says so when the server refuses the save, and stays open', async () => {
    const onClose = vi.fn()
    updateMutate.mockRejectedValueOnce(new Error('refused'))
    renderEditor({ transaction: linkedLeg, onClose })
    pickOption('Vacation Fund', 'To account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('can say none of these, write the missing one', async () => {
    transferCandidates = [
      { id: 'cand-1', date: '2026-08-20', amount: '500.00', memo: 'Unrelated', cleared: 'cleared' },
    ]
    renderEditor({ transaction: orphanLeg })

    fireEvent.click(screen.getByRole('radio', { name: /None of these/ }))
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ transfer_create_partner: true })
    )
  })

  it('asks nothing when there is no candidate to confuse it with', () => {
    renderEditor({ transaction: orphanLeg })
    expect(screen.queryByText(/which transaction in/i)).not.toBeInTheDocument()
  })
})

/**
 * The "Payee Not Sent" report: a card payment recorded from the wrong account,
 * fixed by picking "Transfer : Harborstone Checking" in the payee box. The
 * body took a transfer's account from the account control, the box was never
 * read, and Save closed the dialog having changed nothing — twice.
 */
describe('TransactionEditor transfer payee', () => {
  const linkedLeg = makeTransaction({
    id: 't-xfer',
    account_id: 'acc-1',
    date: '2026-08-20',
    amount: -500,
    category_id: null,
    payee_id: 'p-to-savings',
    memo: null,
    cleared: 'uncleared',
    transfer_id: 't-far',
    counterpart_account_id: 'acc-2',
  })

  const PAYEES = [
    { id: 'p-to-savings', name: 'Transfer : Savings', transfer_account_id: 'acc-2' },
    { id: 'p-to-vacation', name: 'Transfer : Vacation Fund', transfer_account_id: 'acc-3' },
    {
      id: 'p-grocer',
      name: 'Harbor Grocer',
      transfer_account_id: null,
      default_category_id: null,
    },
  ]

  function payeeBox() {
    return screen.getByPlaceholderText('Search or enter payee...') as HTMLInputElement
  }

  function typePayee(value: string) {
    fireEvent.focus(payeeBox())
    fireEvent.change(payeeBox(), { target: { value } })
  }

  beforeEach(() => {
    updateMutate.mockClear()
    toastError.mockClear()
    toastPlain.mockClear()
    confirmAsk.mockClear()
    confirmAsk.mockResolvedValue(true)
    transferCandidates = []
    payeesData = PAYEES
  })

  afterEach(() => {
    payeesData = []
  })

  it('moves the other leg when another account is picked in the payee box', async () => {
    renderEditor({ transaction: linkedLeg })
    typePayee('Vac')
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Vacation Fund' }))

    // The box and the account control say the same thing — one destination.
    expect(payeeBox().value).toBe('Transfer : Vacation Fund')
    expect((screen.getByRole('combobox', { name: 'To account' }) as HTMLInputElement).value).toBe(
      'Vacation Fund'
    )
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't-xfer', transfer_account_id: 'acc-3' })
    )
  })

  it('offers destinations as accounts, never transfer payees by name', () => {
    renderEditor({ transaction: linkedLeg })
    typePayee('Transfer')
    expect(screen.queryByRole('button', { name: 'Transfer : Vacation Fund' })).toBeNull()
    expect(screen.getByRole('group', { name: 'Transfer to account' })).toBeInTheDocument()
  })

  it('keeps the payee box in step with the account control', () => {
    renderEditor({ transaction: linkedLeg })
    expect(payeeBox().value).toBe('Transfer : Savings')
    pickOption('Vacation Fund', 'To account')
    expect(payeeBox().value).toBe('Transfer : Vacation Fund')
  })

  it('asks before a plain payee breaks a linked transfer', async () => {
    confirmAsk.mockResolvedValueOnce(false)
    renderEditor({ transaction: linkedLeg })
    typePayee('Harbor')
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Harbor Grocer' }))

    await waitFor(() => expect(confirmAsk).toHaveBeenCalled())
    // Declined: still a transfer, still pointing where it did.
    expect(screen.getByRole('combobox', { name: 'To account' })).toBeInTheDocument()
  })

  it('breaks the transfer, then files the payee, once the break is confirmed', async () => {
    renderEditor({ transaction: linkedLeg })
    typePayee('Harbor')
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Harbor Grocer' }))
    await waitFor(() =>
      expect(screen.queryByRole('combobox', { name: 'To account' })).not.toBeInTheDocument()
    )
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(2))
    expect(updateMutate.mock.calls[0][0]).toEqual({ id: 't-xfer', transfer_account_id: null })
    expect(updateMutate.mock.calls[1][0]).toMatchObject({ payee_id: 'p-grocer' })
  })

  it('refuses typed text it cannot send, rather than dropping it', async () => {
    const onClose = vi.fn()
    renderEditor({ transaction: linkedLeg, onClose })
    typePayee('Harborstone')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect(updateMutate).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('empties a transfer payee out of the box when the toggle goes off', async () => {
    renderEditor({ transaction: linkedLeg })
    fireEvent.click(screen.getByLabelText('Transfer to account'))
    expect(payeeBox().value).toBe('')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(2))
    // Never the transfer payee: that would name a transfer the row no longer is.
    expect(updateMutate.mock.calls[1][0].payee_id).toBeUndefined()
  })

  it('says so when the save changed nothing', async () => {
    updateMutate.mockResolvedValueOnce({ changed: false })
    const onClose = vi.fn()
    renderEditor({ transaction: linkedLeg, onClose })
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(toastPlain).toHaveBeenCalledWith('Nothing changed'))
    expect(onClose).toHaveBeenCalled()
  })

  it('says nothing extra when the save changed something', async () => {
    renderEditor({ transaction: linkedLeg })
    fireEvent.click(submitButton('Save'))
    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(toastPlain).not.toHaveBeenCalledWith('Nothing changed')
  })

  it('labels the other account by which way the money went', () => {
    // The inflow leg of a card payment: the money came FROM the other account.
    renderEditor({
      transaction: makeTransaction({ ...linkedLeg, id: 't-in', amount: 500 }),
    })
    expect(screen.getByRole('combobox', { name: 'From account' })).toBeInTheDocument()
  })
})

describe('TransactionEditor on a reconciled transaction', () => {
  // Reconciliation locks the money (backend domain/reconciliation.py): the
  // amount, date and cleared state are shown locked and never sent; the
  // bookkeeping — memo, category, payee — still saves.
  const reconciled = makeTransaction({
    id: 't9',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -20,
    category_id: 'cat-1',
    payee_id: null,
    memo: 'old note',
    cleared: 'reconciled',
    transfer_id: null,
    is_split: false,
  })

  beforeEach(() => {
    updateMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
  })

  it('locks the money and leaves the bookkeeping editable', async () => {
    renderEditor({ transaction: reconciled, accountId: null })

    expect(document.querySelector('input[type="date"]')).toBeDisabled()
    amountInputs().forEach((input) => expect(input).toBeDisabled())
    expect(screen.getByLabelText('Cleared')).toHaveTextContent('Reconciled')
    expect(screen.getByText(/the amount, date and cleared state are locked/)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('Optional note...'), {
      target: { value: 'filed properly' },
    })
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    const sent = updateMutate.mock.calls[0][0]
    expect(sent).toMatchObject({ id: 't9', memo: 'filed properly' })
    expect(sent).not.toHaveProperty('amount')
    expect(sent).not.toHaveProperty('date')
    expect(sent).not.toHaveProperty('cleared')
  })
})

/**
 * Moving a row to another account. The rules are the server's
 * (backend domain/account_move.py); what is proved here is that the control
 * is offered where it should be, withheld where the save would be refused,
 * and that what leaves the editor says "move" in the way PATCH understands.
 */
describe('TransactionEditor account picker', () => {
  const row = makeTransaction({
    id: 't10',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -41.8,
    category_id: 'cat-1',
    payee_id: null,
    memo: null,
    cleared: 'uncleared',
    transfer_id: null,
    is_split: false,
    sync_id: null,
    parent_transaction_id: null,
  })

  beforeEach(() => {
    updateMutate.mockClear()
    createMutate.mockClear()
    replaceSplitsMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
    transferCandidates = []
    splitLines = undefined
  })

  function accountSelect() {
    return screen.getByRole('combobox', { name: 'Account' })
  }

  function splitAmountInputs() {
    return screen
      .getAllByPlaceholderText('0.00')
      .filter((el) => el.classList.contains('txn-editor__split-amount'))
  }

  it('offers the account on an existing row opened from its own register', () => {
    // The case the editor used to hide: a row is only visible from the
    // register it landed in, so hiding the field there hid it everywhere.
    renderEditor({ transaction: row, accountId: 'acc-1' })
    expect((accountSelect() as HTMLInputElement).value).toBe('Checking')
  })

  it('sends the new account with the rest of the edit', async () => {
    renderEditor({ transaction: row, accountId: 'acc-1' })
    pickOption('Savings', 'Account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't10', account_id: 'acc-2' })
    )
  })

  it('keeps the closed account a row sits in on offer after another is picked', () => {
    // "Current" used to be the account PICKED, so choosing anything else
    // dropped the closed account from the list and the row could not be put
    // back where it was.
    renderEditor({ transaction: { ...row, account_id: 'acc-9' }, accountId: 'acc-9' })
    expect((accountSelect() as HTMLInputElement).value).toBe('Old Savings (closed)')

    pickOption('Savings', 'Account')
    fireEvent.focus(accountSelect())

    expect(screen.getByRole('option', { name: 'Old Savings (closed)' })).toBeInTheDocument()
  })

  it('picks no account for a new row added from the budget view', () => {
    // Nothing is pre-selected: a default account is a choice nobody made,
    // and it put rows in whichever account the previous entry used.
    renderEditor({ accountId: null })
    expect((accountSelect() as HTMLInputElement).value).toBe('')
  })

  it('leaves a new row started from a register pinned to that register', () => {
    renderEditor({ accountId: 'acc-1' })
    expect(screen.queryByRole('combobox', { name: 'Account' })).not.toBeInTheDocument()
  })

  it('will not offer to move a bank-fed row', () => {
    renderEditor({ transaction: { ...row, sync_id: 'feed-1' }, accountId: 'acc-1' })
    expect(screen.queryByRole('combobox', { name: 'Account' })).not.toBeInTheDocument()
    expect(screen.getByText(/bank feed decides/)).toBeInTheDocument()
  })

  it('will not offer to move a reconciled row', () => {
    renderEditor({ transaction: { ...row, cleared: 'reconciled' }, accountId: 'acc-1' })
    expect(screen.queryByRole('combobox', { name: 'Account' })).not.toBeInTheDocument()
    expect(screen.getByText(/statement vouched/)).toBeInTheDocument()
  })

  it('clears the category when the row moves to a tracking account', async () => {
    // The field disappears with the account change, so the note is the only
    // place the user hears about it — and an omitted field clears nothing.
    renderEditor({ transaction: row, accountId: 'acc-1' })
    pickOption('Cascade Point Brokerage', 'Account')
    expect(screen.getByText(/Groceries will be cleared/)).toBeInTheDocument()

    fireEvent.click(submitButton('Save'))
    await waitFor(() => expect(updateMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: 'acc-4', category_id: null })
    )
  })

  /**
   * A split saves through its own request, and the account went missing from
   * both of them: the picker moved, Save reported success, and the row stayed
   * in the account it was scanned into. Receipts are the flow that produces
   * splits, and a receipt filed against the wrong card is exactly the row
   * somebody is trying to move.
   */
  it('sends the new account when an existing split is saved', async () => {
    splitLines = [
      { id: 'l1', amount: -40, category_id: 'cat-1', memo: null },
      { id: 'l2', amount: -1.8, category_id: 'cat-2', memo: null },
    ]
    renderEditor({ transaction: { ...row, is_split: true }, accountId: 'acc-1' })
    pickOption('Savings', 'Account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(replaceSplitsMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't10', account_id: 'acc-2' })
    )
  })

  /**
   * A split's total was locked in this dialog ("the sum of its lines") and
   * refused by the server everywhere else, so a total typed in wrong could
   * only be fixed by deleting the transaction. It is editable now, and the
   * save carries it with the lines.
   */
  it('lets an existing split’s total be corrected, and sends it with the lines', async () => {
    splitLines = [
      { id: 'l1', amount: -40, category_id: 'cat-1', memo: null },
      { id: 'l2', amount: -1.8, category_id: 'cat-2', memo: null },
    ]
    renderEditor({ transaction: { ...row, is_split: true }, accountId: 'acc-1' })
    const outflow = document.querySelector('.txn-editor__field--outflow input') as HTMLInputElement
    expect(outflow.disabled).toBe(false)

    fireEvent.change(outflow, { target: { value: '45.80' } })
    // 4.00 is now unassigned; the lines have to reach the new total first.
    expect(submitButton('Save')).toBeDisabled()
    fireEvent.change(splitAmountInputs()[0], { target: { value: '44.00' } })
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(replaceSplitsMutate).toHaveBeenCalled())
    expect(replaceSplitsMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 't10',
        amount: -45.8,
        splits: [
          expect.objectContaining({ id: 'l1', amount: -44 }),
          expect.objectContaining({ id: 'l2', amount: -1.8 }),
        ],
      })
    )
    // The PATCH beside it never carries the amount: the server refuses a
    // split's total there.
    expect(updateMutate.mock.calls.at(-1)![0]).not.toHaveProperty('amount')
  })

  it('keeps a reconciled split’s total locked', () => {
    splitLines = [
      { id: 'l1', amount: -40, category_id: 'cat-1', memo: null },
      { id: 'l2', amount: -1.8, category_id: 'cat-2', memo: null },
    ]
    renderEditor({
      transaction: { ...row, is_split: true, cleared: 'reconciled' },
      accountId: 'acc-1',
    })
    const outflow = document.querySelector('.txn-editor__field--outflow input') as HTMLInputElement
    expect(outflow.disabled).toBe(true)
  })

  it('sends the new account when a row is split in place', async () => {
    renderEditor({ transaction: row, accountId: 'acc-1' })
    fireEvent.click(screen.getByTitle('Split this transaction'))
    const legs = splitAmountInputs()
    fireEvent.change(legs[0], { target: { value: '40.00' } })
    fireEvent.change(legs[1], { target: { value: '1.80' } })
    pickOption('Groceries', 'Split category', 0)
    pickOption('Fun', 'Split category', 1)
    pickOption('Savings', 'Account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(convertMutate).toHaveBeenCalled())
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't10', account_id: 'acc-2' })
    )
  })

  it('moves a transfer leg in its own request, before the rest of the edit', async () => {
    // Two accounts cannot change in one PATCH — the row's and the one it
    // points at — so the move goes first and the second call carries the
    // row's own (now unchanged) account.
    const leg = { ...row, transfer_id: 't11', counterpart_account_id: 'acc-2' }
    renderEditor({ transaction: leg as unknown as Transaction, accountId: 'acc-1' })
    pickOption('Vacation Fund', 'Account')
    fireEvent.click(submitButton('Save'))

    await waitFor(() => expect(updateMutate).toHaveBeenCalledTimes(2))
    expect(updateMutate.mock.calls[0][0]).toEqual({ id: 't10', account_id: 'acc-3' })
    expect(updateMutate.mock.calls[1][0]).toMatchObject({
      id: 't10',
      account_id: 'acc-3',
      transfer_account_id: 'acc-2',
    })
  })
})

/**
 * An AI-created row opened on a phone. The receipt used to stack above the
 * form in a pane capped at a third of the screen, which with the keyboard up
 * left almost nothing to edit in, and could not be collapsed. There it is a
 * button to the full-screen viewer now; the side-by-side pane is desktop-only.
 */
describe('TransactionEditor reviewing a scanned receipt', () => {
  const scanned = makeTransaction({
    id: 't-ai',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -42,
    category_id: 'cat-1',
    payee_id: null,
    memo: null,
    cleared: 'uncleared',
    transfer_id: null,
    is_split: false,
    created_via: 'ai_receipt',
  })
  const job = {
    id: 'job-1',
    kind: 'receipt',
    status: 'completed',
    attachment_ids: ['att-1'],
    views_left: 3,
    payload: { content_type: 'image/jpeg' },
    result: null,
    error: null,
  } as unknown as AIJob

  afterEach(() => {
    media.mobile = false
  })

  it('shows the receipt beside the form on a desktop', () => {
    renderEditor({ transaction: scanned, aiJob: job })
    expect(screen.getByTestId('receipt-pane')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-button')).toBeNull()
  })

  it('leaves the screen to the form on a phone, the receipt one tap away', () => {
    media.mobile = true
    renderEditor({ transaction: scanned, aiJob: job })
    expect(screen.getByTestId('receipt-button')).toBeInTheDocument()
    expect(screen.queryByTestId('receipt-pane')).toBeNull()
  })

  describe('a read that failed its checks', () => {
    // The date read years back and was set to today; the total disagrees
    // with the payment line. Invented figures.
    const checked = {
      ...job,
      status: 'done',
      result: {
        draft: {
          payee: 'Warehouse Club',
          amount: '-42.00',
          date: '2030-01-10',
          category: null,
          memo: null,
          confidence: 0.5,
          checks: ['date', 'amount'],
          date_read: '2027-07-09',
          tender_amount: '42.30',
          line_items_total: null,
        },
      },
    } as unknown as AIJob

    it('names each field in the banner', () => {
      renderEditor({ transaction: scanned, aiJob: checked })
      expect(screen.getByText(/The date read as .*2027.* check it\./)).toBeInTheDocument()
      expect(
        screen.getByText(/The total read as .*42\.00, but the payment line says .*42\.30/)
      ).toBeInTheDocument()
    })

    it('outlines the date and the outflow box until each is changed', () => {
      renderEditor({ transaction: scanned, aiJob: checked })
      const dateInput = screen.getByLabelText('Date')
      const [outflow, inflow] = amountInputs()
      expect(dateInput).toHaveClass('txn-editor__input--check')
      expect(outflow).toHaveClass('txn-editor__input--check')
      expect(inflow).not.toHaveClass('txn-editor__input--check')

      setDate('2030-01-09')
      fireEvent.change(outflow, { target: { value: '42.30' } })
      expect(dateInput).not.toHaveClass('txn-editor__input--check')
      expect(outflow).not.toHaveClass('txn-editor__input--check')
    })

    it('outlines nothing for a read that passed', () => {
      renderEditor({ transaction: scanned, aiJob: job })
      expect(document.querySelector('.txn-editor__input--check')).toBeNull()
    })
  })
})

/**
 * Describe and From receipt replace the manual form — a scan by handing off
 * to a review editor, a description by overwriting the fields. Typing into
 * Manual entry and then trying one threw the typed entry away; Quick add's
 * Scan button had the same fault with a long split. Once an entry is
 * started they go inactive, and say why when tapped.
 */
describe('TransactionEditor entry-method tabs once an entry is started', () => {
  const tab = (name: RegExp) => screen.getByRole('tab', { name })

  beforeEach(() => {
    toastPlain.mockClear()
    createMutate.mockClear()
  })

  it('offers Describe and From receipt on an empty form', () => {
    renderEditor({ accountId: null })
    fireEvent.click(tab(/From receipt/))
    expect(screen.getByTestId('scan-tab')).toBeInTheDocument()
  })

  it('keeps the typed entry when From receipt is tapped', () => {
    renderEditor({ accountId: null })
    fireEvent.change(amountInputs()[0], { target: { value: '84.20' } })

    expect(tab(/From receipt/)).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(tab(/From receipt/))

    expect(screen.queryByTestId('scan-tab')).toBeNull()
    expect(amountInputs()[0]).toHaveValue('84.20')
    expect(toastPlain).toHaveBeenCalledWith(
      expect.stringMatching(/attach the receipt/),
      expect.anything()
    )
  })

  it('keeps a started split when Describe is tapped', () => {
    renderEditor({ accountId: null })
    fireEvent.click(screen.getByTitle('Split this transaction'))

    fireEvent.click(tab(/Describe it/))
    expect(screen.queryByRole('button', { name: 'Draft it' })).toBeNull()
    expect(toastPlain).toHaveBeenCalled()
  })

  it("does not count the editor's own prefill as an entry", () => {
    // Adding from a budget row pre-picks that row's category; nobody typed it.
    renderEditor({ accountId: null, initialCategoryId: 'cat-1' })
    expect(tab(/From receipt/)).toHaveAttribute('aria-disabled', 'false')
  })
})

/**
 * Describe from the editor. The words are queued like a receipt — nobody
 * waits on the model — so the tab hands the form the editor's account (none
 * is fine: it waits in AI Activity) and the editor closes once it is sent.
 */
describe('TransactionEditor Describe tab', () => {
  it('sends with no account when none is chosen', () => {
    const onClose = vi.fn()
    renderEditor({ accountId: null, onClose })
    fireEvent.click(screen.getByRole('tab', { name: /Describe it/ }))
    expect(nlForm.accountId).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onClose).toHaveBeenCalled()
    expect(createMutate).not.toHaveBeenCalled()
  })

  it('sends with the account picked above it', () => {
    renderEditor({ accountId: null })
    pickOption('Savings', 'Account')
    fireEvent.click(screen.getByRole('tab', { name: /Describe it/ }))
    expect(nlForm.accountId).toBe('acc-2')
  })

  it("sends with the register's own account", () => {
    renderEditor({ accountId: 'acc-1' })
    fireEvent.click(screen.getByRole('tab', { name: /Describe it/ }))
    expect(nlForm.accountId).toBe('acc-1')
  })
})

/**
 * On a phone the split's lines open full-screen (SplitSheet, via PhoneSplit);
 * the form keeps one summary row. The save is the editor's, unchanged — what
 * matters here is that lines made in the sheet reach it, memos included.
 */
describe('TransactionEditor splitting on a phone', () => {
  const option = (name: string) =>
    screen
      .getAllByText(name)
      .find((el) => el.className.includes('selection-sheet__option-label'))!
      .closest('button')!

  beforeEach(() => {
    media.mobile = true
    createMutate.mockClear()
    confirmOverspend.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
    splitLines = undefined
  })
  afterEach(() => {
    media.mobile = false
    splitLines = undefined
  })

  it('opens the sheet from Split, and saves what was made there', async () => {
    renderEditor({ accountId: 'acc-1' })
    fireEvent.change(amountInputs()[0], { target: { value: '120' } })
    fireEvent.click(screen.getByTitle('Split this transaction'))

    fireEvent.click(splitField(1, 'category'))
    fireEvent.click(option('Groceries'))
    fireEvent.change(splitField(1, 'amount'), { target: { value: '84.20' } })
    fireEvent.change(splitField(1, 'memo'), { target: { value: 'Weekly shop' } })
    fireEvent.click(screen.getByRole('button', { name: /Cover the remaining/ }))
    fireEvent.click(option('Fun'))
    fireEvent.click(screen.getAllByRole('button', { name: 'Done' }).at(-1)!)

    expect(screen.getByRole('button', { name: 'Edit split' }).textContent).toContain('Fully split')
    fireEvent.click(submitButton())
    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    expect(createMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: -120,
        splits: [
          expect.objectContaining({ amount: -84.2, category_id: 'cat-1', memo: 'Weekly shop' }),
          expect.objectContaining({ amount: -35.8, category_id: 'cat-2' }),
        ],
      })
    )
  })

  it('summarises a saved split, whose sheet offers no un-split', () => {
    splitLines = [
      { id: 'l1', amount: -40, category_id: 'cat-1', memo: null },
      { id: 'l2', amount: -1.8, category_id: 'cat-2', memo: null },
    ]
    renderEditor({
      transaction: makeTransaction({
        id: 't11',
        account_id: 'acc-1',
        date: '2030-01-10',
        amount: -41.8,
        category_id: null,
        payee_id: null,
        memo: null,
        cleared: 'uncleared',
        transfer_id: null,
        is_split: true,
      }),
      accountId: 'acc-1',
    })
    const row = screen.getByRole('button', { name: 'Edit split' })
    expect(row.textContent).toContain('Groceries, Fun')
    expect(row.textContent).toContain('Fully split')
    fireEvent.click(row)
    // A saved $1.80 line used to open as "1.8" — String() on the served amount.
    expect(splitField(2, 'amount').value).toBe('1.80')
    expect(screen.queryByRole('button', { name: /Don't split/ })).toBeNull()
  })
})

describe('TransactionEditor starting and stopping a split', () => {
  // Quick add always carried the pick into the first line and back out; the
  // editor dropped it both ways, so splitting a Groceries row began blank.
  it('carries the chosen category into the first line, and back out', () => {
    renderEditor({ accountId: 'acc-1' })
    fireEvent.change(amountInputs()[0], { target: { value: '120' } })
    pickOption('Groceries')
    fireEvent.click(screen.getByTitle('Split this transaction'))

    const legs = screen.getAllByRole<HTMLInputElement>('combobox', { name: 'Split category' })
    expect(legs[0].value).toBe('Groceries')
    expect(legs[1].value).toBe('')

    fireEvent.click(screen.getByTitle('Switch to single category'))
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Category' }).value).toBe(
      'Groceries'
    )
  })
})

/**
 * A projected interest row (the server wrote it from the loan's terms) says
 * what it is in the editor, before anyone edits it — which edits make it the
 * person's own, and that deleting it skips the month. An ordinary row says
 * nothing.
 */
describe('a projected interest row', () => {
  const projection = makeTransaction({
    id: 't30',
    account_id: 'acc-1',
    date: '2030-01-10',
    amount: -120,
    category_id: null,
    payee_id: null,
    memo: null,
    cleared: 'uncleared',
    transfer_id: null,
    is_split: false,
    sync_id: null,
    parent_transaction_id: null,
    projected_interest_month: '2030-01-01',
  })

  it('carries the note', () => {
    renderEditor({ transaction: projection })
    const note = screen.getByText(/Projected interest/).closest('[data-tone]')
    expect(note).toHaveTextContent(/makes it yours/)
  })

  it('an ordinary row carries none', () => {
    renderEditor({ transaction: { ...projection, projected_interest_month: null } })
    expect(screen.queryByText(/Projected interest/)).not.toBeInTheDocument()
  })
})

/**
 * The editor used to copy the payee's stored default into the category the
 * moment a payee was picked, and Save then sent it as a choice — so the
 * server's per-payee rule never ran for a hand-entered row. It now shows the
 * server's own guess, and never over a category the person chose.
 */
describe("TransactionEditor fills the server's category guess", () => {
  const GROCER = {
    id: 'p-grocer',
    name: 'Harbor Grocer',
    transfer_account_id: null,
    default_category_id: 'cat-2',
  }

  function pickGrocer() {
    const box = screen.getByPlaceholderText('Search or enter payee...')
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: 'Harbor' } })
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Harbor Grocer' }))
  }

  function categoryValue() {
    return screen.getByRole<HTMLInputElement>('combobox', { name: 'Category' }).value
  }

  beforeEach(() => {
    createMutate.mockClear()
    confirmOverspend.mockImplementation(() => Promise.resolve(true))
    payeesData = [GROCER]
    guess.fn = (payeeId, cents) => (payeeId === 'p-grocer' && cents === -1234 ? 'cat-1' : null)
  })

  afterEach(() => {
    payeesData = []
    guess.fn = () => undefined
  })

  it('fills the guess for the payee and signed amount, not the stored default', async () => {
    renderEditor({ accountId: 'acc-1' })
    fireEvent.change(amountInputs()[0], { target: { value: '12.34' } })
    pickGrocer()
    await waitFor(() => expect(categoryValue()).toBe('Groceries'))
  })

  it('follows a new amount while the field still holds its own guess', async () => {
    renderEditor({ accountId: 'acc-1' })
    fireEvent.change(amountInputs()[0], { target: { value: '12.34' } })
    pickGrocer()
    await waitFor(() => expect(categoryValue()).toBe('Groceries'))
    // The server would leave this amount blank, so the field clears.
    fireEvent.change(amountInputs()[0], { target: { value: '99' } })
    await waitFor(() => expect(categoryValue()).toBe(''))
  })

  it('never overwrites a category the person chose', async () => {
    renderEditor({ accountId: 'acc-1' })
    pickOption('Fun')
    fireEvent.change(amountInputs()[0], { target: { value: '12.34' } })
    pickGrocer()
    await new Promise((r) => setTimeout(r, 400))
    expect(categoryValue()).toBe('Fun')
  })

  it('saves with no category when Save comes before the guess', async () => {
    guess.fn = () => undefined // still in flight
    renderEditor({ accountId: 'acc-1' })
    fireEvent.change(amountInputs()[0], { target: { value: '12.34' } })
    pickGrocer()
    fireEvent.click(submitButton())
    await waitFor(() => expect(createMutate).toHaveBeenCalled())
    // No category sent: the server files it by the same rule.
    expect((createMutate.mock.calls[0] as unknown[])[0]).toMatchObject({ amount: -12.34 })
    expect(
      ((createMutate.mock.calls[0] as unknown[])[0] as { category_id?: string | null })
        .category_id ?? null
    ).toBeNull()
  })
})

/**
 * The possible-duplicate list beside an entry wrote its amounts by hand —
 * `$` and `toFixed(2)` — so a euro budget read dollars, a thousand-dollar
 * charge lost its grouping, and privacy mode printed every figure in full.
 */
describe('TransactionEditor similar transactions', () => {
  const SIMILAR = {
    id: 'sim-1',
    date: '2026-09-03',
    amount: -1234.5,
    payee_id: null,
    memo: 'Harborstone rent',
    cleared: 'cleared',
    import_description: null,
  }
  const USD = formatSettings.current

  beforeEach(() => {
    similarData = [SIMILAR]
  })
  afterEach(() => {
    similarData = []
    formatSettings.current = USD
    useAppStore.setState({ privacyMode: false })
  })

  function openSimilar() {
    renderEditor()
    fireEvent.click(screen.getByRole('button', { name: /1 similar transaction found/ }))
    return screen.getByText('Harborstone rent').closest('li')!
  }

  it('groups thousands and puts the minus before the symbol', () => {
    expect(openSimilar()).toHaveTextContent('-$1,234.50')
  })

  it('prints the budget currency, not a dollar sign', () => {
    formatSettings.current = { ...USD, currencyCode: 'EUR', numberFormat: 'dot_comma' }
    const row = openSimilar()
    expect(row).toHaveTextContent('-€1.234,50')
    expect(row).not.toHaveTextContent('$')
  })

  it('masks the amount in privacy mode', () => {
    useAppStore.setState({ privacyMode: true })
    const row = openSimilar()
    expect(row).toHaveTextContent('$••••')
    expect(row.textContent).not.toMatch(/1,?234/)
  })
})
