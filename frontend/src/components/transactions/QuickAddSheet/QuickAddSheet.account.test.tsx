/**
 * Scan and Save with no account chosen.
 *
 * v2026.09.21 stopped pre-selecting the account, and Scan and Save sat
 * disabled until one was picked — greyed out, with nothing on screen saying
 * why, so on a phone it read as "scanning is broken". Both now ask: choosing
 * an account carries on with what was tapped, and a dismissed picker leaves
 * the Account row marked with what is waiting on it.
 *
 * Scan asks AFTER the photo. It used to ask first, only because iOS opens
 * the camera inside a tap and nowhere else — which put a question about
 * accounts between the person and the receipt in their hand. The photos are
 * held while the account is asked, and a dismissed picker keeps them.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  submit: vi.fn(),
  create: vi.fn(),
  closeQuickAdd: vi.fn(),
  maxViews: 4,
}))

vi.mock('../../../api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn() },
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('../../../api/transactions', () => ({
  useCreateTransaction: () => ({ mutateAsync: h.create, isPending: false }),
}))
vi.mock('../../../api/attachments', async (importOriginal) => ({
  isPdfAttachment: (await importOriginal<typeof import('../../../api/attachments')>())
    .isPdfAttachment,
  ATTACHMENT_ACCEPT: '',
  acceptAttachable: (files: Iterable<File>) => Array.from(files),
  uploadFilesToTransaction: vi.fn(() => Promise.resolve({ failed: [] })),
}))
vi.mock('../../../api/ai', () => ({
  useAIStatus: () => ({
    data: { enabled: true, available: false, receipt_max_views: h.maxViews },
  }),
}))
vi.mock('../../../api/aiJobs', () => ({
  useSubmitReceipt: () => ({ mutateAsync: h.submit, isPending: false }),
}))
vi.mock('../../../api/payees', () => ({
  usePayees: () => ({ data: [] }),
  useNearbyPayees: () => ({ data: [] }),
  useCreatePayee: () => ({ mutateAsync: vi.fn() }),
  usePayeeCategoryGuess: () => ({ data: undefined }),
}))
vi.mock('../../../api/categories', () => ({
  useCategories: () => ({ data: [] }),
  useCategoryGroups: () => ({ data: [] }),
}))
vi.mock('../../../api/accounts', () => ({
  useAccounts: () => ({
    data: [{ id: 'acc-1', name: 'Checking', on_budget: true, is_closed: false }],
  }),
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
vi.mock('../../../stores/appStore', () => ({
  useAppStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      currentBudgetId: 'budget-1',
      recentAccountIds: [],
      noteAccountUsed: vi.fn(),
      locationEnabled: false,
      privacyMode: false,
    }),
}))
vi.mock('../../../stores/uiStore', () => ({
  useUIStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ quickAddOpen: true, closeQuickAdd: h.closeQuickAdd }),
}))
vi.mock('../../../hooks/useCurrentPosition', () => ({ useCurrentPosition: () => null }))
vi.mock('../../../hooks/useMediaQuery', () => ({
  useIsTouch: () => true,
  useIsMobile: () => true,
}))
// Stands in for the Describe sheet: says which account it was opened with.
vi.mock('../../ai/NLQuickEntry', () => ({
  NLQuickEntry: ({ accountId, onClose }: { accountId: string | null; onClose: () => void }) => (
    <div data-testid="describe-sheet" data-account={accountId ?? 'none'}>
      <button type="button" onClick={onClose}>
        Back
      </button>
    </div>
  ),
}))
vi.mock('../../../utils/haptics', () => ({ hapticTick: vi.fn() }))
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))
vi.mock('../../../utils/toastUndo', () => ({ useUndoToast: () => vi.fn() }))

import { QuickAddSheet } from './QuickAddSheet'

/** Which file inputs were opened, in order. */
let opened: HTMLInputElement[] = []

beforeEach(() => {
  h.maxViews = 4
  h.submit.mockReset()
  h.submit.mockResolvedValue({})
  h.create.mockReset()
  h.create.mockResolvedValue({ id: 'txn-new', account_id: 'acc-1' })
  opened = []
  vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
    this: HTMLInputElement
  ) {
    opened.push(this)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function renderSheet() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <QuickAddSheet />
    </QueryClientProvider>
  )
}

const scanButton = () => screen.getByRole('button', { name: /Scan receipt/ })
const accountRow = () =>
  screen
    .getAllByText('Account')
    .find((el) => el.className.includes('quick-add__row-label'))!
    .closest('button')!
const scanInput = () => screen.getByLabelText<HTMLInputElement>('Receipts to scan')

/** The option row inside the open selection sheet — by class, not bare text,
 *  because dismissed sheets linger in jsdom. */
function optionRow(name: string): HTMLElement {
  const label = screen
    .getAllByText(name)
    .find((el) => el.className.includes('selection-sheet__option-label'))
  return label!.closest('button')!
}

const LET_RECEIPT_DECIDE = 'Let the receipt decide — its card, or AI Activity asks'
const DECIDE_LATER = 'Decide later — it waits in AI Activity'
const receipt = (name = 'receipt.jpg') => new File(['x'], name, { type: 'image/jpeg' })
const pick = (...files: File[]) => fireEvent.change(scanInput(), { target: { files } })
/** The photos one scan sent, by name: jsdom Files all compare equal. */
const sent = (call = 0) =>
  (h.submit.mock.calls[call][0] as { files: File[] }).files.map((f) => f.name)
const offeredAccounts = () =>
  screen
    .queryAllByText('Checking')
    .filter((el) => el.className.includes('selection-sheet__option-label'))

describe('Scan receipt: the photo first, then the account', () => {
  it('is tappable, not disabled, with no account', () => {
    renderSheet()
    expect(scanButton()).not.toBeDisabled()
  })

  it('opens the camera straight away, before any account question', () => {
    renderSheet()
    fireEvent.click(scanButton())

    expect(opened).toEqual([scanInput()])
    expect(offeredAccounts()).toEqual([])
  })

  it('asks which account paid once the photo is back, then queues it there', async () => {
    renderSheet()
    fireEvent.click(scanButton())
    const photo = receipt()
    pick(photo)

    expect(screen.getByText('Which account paid?')).toBeInTheDocument()
    expect(h.submit).not.toHaveBeenCalled()
    fireEvent.click(optionRow('Checking'))

    await waitFor(() =>
      expect(h.submit).toHaveBeenCalledWith({ files: [photo], accountId: 'acc-1' })
    )
    expect(accountRow()).not.toHaveClass('quick-add__row--asked')
  })

  it('counts the photos in the question when there are several receipts', () => {
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt('a.jpg'), receipt('b.jpg'))
    fireEvent.click(screen.getByRole('button', { name: '2 receipts' }))

    expect(screen.getByText('Which account paid for these 2?')).toBeInTheDocument()
  })

  it('asks whether several photos are one receipt before asking anything else', () => {
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt('a.jpg'), receipt('b.jpg'))

    expect(screen.getByText('2 photos picked')).toBeInTheDocument()
    expect(screen.queryByText(/Which account paid/)).toBeNull()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('sends one receipt’s photos together, as one scan', async () => {
    // Two photos of one long receipt used to queue two scans, and so two
    // transactions for one purchase.
    renderSheet()
    fireEvent.click(scanButton())
    const [top, bottom] = [receipt('top.jpg'), receipt('bottom.jpg')]
    pick(top, bottom)
    fireEvent.click(screen.getByRole('button', { name: 'One receipt (2 photos)' }))

    expect(screen.getByText('Which account paid?')).toBeInTheDocument()
    fireEvent.click(optionRow('Checking'))

    await waitFor(() => expect(h.submit).toHaveBeenCalledTimes(1))
    expect(h.submit).toHaveBeenCalledWith({ files: [top, bottom], accountId: 'acc-1' })
    expect(sent()).toEqual(['top.jpg', 'bottom.jpg'])
  })

  it('sends separate receipts one scan each', async () => {
    renderSheet()
    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))
    fireEvent.click(scanButton())
    const [a, b] = [receipt('a.jpg'), receipt('b.jpg')]
    pick(a, b)
    fireEvent.click(screen.getByRole('button', { name: '2 receipts' }))

    await waitFor(() => expect(h.submit).toHaveBeenCalledTimes(2))
    expect(h.submit).toHaveBeenNthCalledWith(1, { files: [a], accountId: 'acc-1' })
    expect(h.submit).toHaveBeenNthCalledWith(2, { files: [b], accountId: 'acc-1' })
    expect([sent(0), sent(1)]).toEqual([['a.jpg'], ['b.jpg']])
  })

  it('offers one receipt only up to the photos the server reads together', () => {
    h.maxViews = 2
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt('a.jpg'), receipt('b.jpg'), receipt('c.jpg'))

    expect(screen.getByRole('button', { name: 'One receipt (3 photos)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '3 receipts' })).not.toBeDisabled()
  })

  it('offers a PDF and a photo only as separate receipts', () => {
    // The server refuses a PDF read beside photos; the choice used to send it
    // and fail with a 422.
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt('a.jpg'), new File(['%PDF'], 'b.pdf', { type: 'application/pdf' }))

    const one = screen.getByRole('button', { name: 'One receipt (2 photos)' })
    expect(one).toBeDisabled()
    expect(one).toHaveAttribute('title', 'A PDF is read on its own, not with photos')
    expect(screen.getByRole('button', { name: '2 receipts' })).not.toBeDisabled()
  })

  it('asks before closing while the photos wait on one receipt or several', () => {
    // A photo taken is never thrown away by closing a sheet: closing here
    // used to drop both photos without a word.
    h.closeQuickAdd.mockReset()
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt('a.jpg'), receipt('b.jpg'))
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.getByText('Discard this transaction?')).toBeInTheDocument()
    expect(h.closeQuickAdd).not.toHaveBeenCalled()
    expect(screen.getByText('2 photos picked')).toBeInTheDocument()
  })

  it('lets the receipt decide: queued with no account', async () => {
    renderSheet()
    fireEvent.click(scanButton())
    const photo = receipt()
    pick(photo)
    fireEvent.click(optionRow(LET_RECEIPT_DECIDE))

    await waitFor(() => expect(h.submit).toHaveBeenCalledWith({ files: [photo], accountId: null }))
  })

  it('keeps the photos when the question is dismissed, and asks again on request', async () => {
    renderSheet()
    fireEvent.click(scanButton())
    const photo = receipt()
    pick(photo)
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(h.submit).not.toHaveBeenCalled()
    expect(screen.getByText('1 receipt waiting for an account')).toBeInTheDocument()
    expect(accountRow()).toHaveClass('quick-add__row--asked')
    expect(screen.getByText('Choose account for receipt')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Choose account' }))
    fireEvent.click(optionRow('Checking'))

    await waitFor(() =>
      expect(h.submit).toHaveBeenCalledWith({ files: [photo], accountId: 'acc-1' })
    )
    expect(screen.queryByText('1 receipt waiting for an account')).toBeNull()
  })

  it('drops the held photos on Discard, queuing nothing', () => {
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt())
    fireEvent.keyDown(document, { key: 'Escape' })

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))

    expect(screen.queryByText('1 receipt waiting for an account')).toBeNull()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('does not send held photos when the account is picked from its own row', () => {
    renderSheet()
    fireEvent.click(scanButton())
    pick(receipt())
    fireEvent.keyDown(document, { key: 'Escape' })

    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))

    // Picking from the row is just picking; the banner still offers to send.
    expect(h.submit).not.toHaveBeenCalled()
    expect(screen.getByText('1 receipt waiting for an account')).toBeInTheDocument()
  })

  it('asks nothing once an account is chosen: the photo goes straight to it', async () => {
    renderSheet()
    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))

    fireEvent.click(scanButton())
    const photo = receipt()
    pick(photo)

    await waitFor(() =>
      expect(h.submit).toHaveBeenCalledWith({ files: [photo], accountId: 'acc-1' })
    )
    expect(screen.queryByText('Which account paid?')).toBeNull()
  })

  it('retries a failed upload the receipt was left to place — it used to do nothing', async () => {
    // Retry read the form's account, which is empty when the receipt decides,
    // so scanReceipts returned before sending anything.
    h.submit.mockRejectedValueOnce(new Error('offline'))
    renderSheet()
    fireEvent.click(scanButton())
    const photo = receipt()
    pick(photo)
    fireEvent.click(optionRow(LET_RECEIPT_DECIDE))
    const retry = await screen.findByRole('button', { name: 'Retry' })

    fireEvent.click(retry)

    await waitFor(() => expect(h.submit).toHaveBeenCalledTimes(2))
    expect(h.submit).toHaveBeenLastCalledWith({ files: [photo], accountId: null })
  })
})

describe('Save before an account is chosen', () => {
  const saveButton = () => screen.getByRole('button', { name: 'Save' })
  const saveAnotherButton = () => screen.getByRole('button', { name: 'Save & add another' })
  const typeAmount = (value: string) =>
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value } })

  it('stays disabled while the amount is missing — asking is only for the account', () => {
    renderSheet()
    expect(saveButton()).toBeDisabled()
    expect(saveAnotherButton()).toBeDisabled()
  })

  it('asks for the account, then saves to it', async () => {
    renderSheet()
    typeAmount('12.50')
    expect(saveButton()).not.toBeDisabled()

    fireEvent.click(saveButton())
    expect(h.create).not.toHaveBeenCalled()
    fireEvent.click(optionRow('Checking'))

    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1))
    expect(h.create.mock.calls[0][0]).toMatchObject({ account_id: 'acc-1', amount: -12.5 })
  })

  it('carries Save & add another through the same question', async () => {
    renderSheet()
    typeAmount('4.00')
    fireEvent.click(saveAnotherButton())
    fireEvent.click(optionRow('Checking'))

    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1))
    expect(h.create.mock.calls[0][0]).toMatchObject({ account_id: 'acc-1', amount: -4 })
  })

  it('says what is waiting when the picker is dismissed, and saves nothing', () => {
    renderSheet()
    typeAmount('12.50')
    fireEvent.click(saveButton())
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(accountRow()).toHaveClass('quick-add__row--asked')
    expect(screen.getByText('Choose account to save')).toBeInTheDocument()
    expect(h.create).not.toHaveBeenCalled()
  })

  it('does not save when the account is chosen from its own row later', () => {
    renderSheet()
    typeAmount('12.50')
    fireEvent.click(saveButton())
    fireEvent.keyDown(document, { key: 'Escape' })

    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))

    expect(h.create).not.toHaveBeenCalled()
    expect(accountRow()).not.toHaveClass('quick-add__row--asked')
  })
})

describe('Deciding the account later is only for scans and descriptions', () => {
  const offered = () =>
    [LET_RECEIPT_DECIDE, DECIDE_LATER].flatMap((label) =>
      screen
        .queryAllByText(label)
        .filter((el) => el.className.includes('selection-sheet__option-label'))
    )

  it('is not offered when the account row is opened on its own', () => {
    renderSheet()
    fireEvent.click(accountRow())
    expect(offered()).toEqual([])
  })

  it('is not offered when Save is the one asking — a saved row needs its account', () => {
    renderSheet()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '12.50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(offered()).toEqual([])
  })
})

describe('Scan receipt once something has been entered', () => {
  // Scanning hands off and closes the sheet. With a long split typed in, the
  // tap discarded all of it — so it is offered only while nothing would be
  // lost, and the receipt attaches to the entry instead.
  it('is gone once an amount is typed, leaving Attach photo', () => {
    renderSheet()
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '84.20' } })

    expect(screen.queryByRole('button', { name: /Scan receipt/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Attach photo/ })).toBeTruthy()
  })

  it('stays offered after only an account is chosen', () => {
    renderSheet()
    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))

    expect(scanButton()).not.toBeDisabled()
  })

  it('comes back when the entry is cleared again', () => {
    renderSheet()
    const amount = screen.getByLabelText('Amount')
    fireEvent.change(amount, { target: { value: '84.20' } })
    fireEvent.change(amount, { target: { value: '' } })

    expect(scanButton()).toBeTruthy()
  })
})

describe('Describe it, like Scan receipt', () => {
  // Describing is queued like a scan now, so it asks for the account the
  // same way, and may decide later — the entry then waits in AI Activity.
  const describeButton = () => screen.getByRole('button', { name: /Describe it/ })
  const sheet = () => screen.getByTestId('describe-sheet')

  beforeEach(() => h.closeQuickAdd.mockClear())

  it('asks for the account first, then opens with it', () => {
    renderSheet()
    fireEvent.click(describeButton())
    expect(screen.queryByTestId('describe-sheet')).toBeNull()

    fireEvent.click(optionRow('Checking'))
    expect(sheet()).toHaveAttribute('data-account', 'acc-1')
  })

  it('may decide the account later', () => {
    renderSheet()
    fireEvent.click(describeButton())
    fireEvent.click(optionRow(DECIDE_LATER))
    expect(sheet()).toHaveAttribute('data-account', 'none')
  })

  it('opens straight away once an account is chosen', () => {
    renderSheet()
    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))
    fireEvent.click(describeButton())
    expect(sheet()).toHaveAttribute('data-account', 'acc-1')
  })

  it('backing out of it leaves quick add open', () => {
    renderSheet()
    fireEvent.click(accountRow())
    fireEvent.click(optionRow('Checking'))
    fireEvent.click(describeButton())
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.queryByTestId('describe-sheet')).toBeNull()
    expect(h.closeQuickAdd).not.toHaveBeenCalled()
  })
})
