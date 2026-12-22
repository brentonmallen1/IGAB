/**
 * The desktop scan is the phone's hand-off: queue the receipt and close.
 * It used to require an account (a greyed-out Scan with nothing saying why)
 * and then sit polling the job until the model finished.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  submit: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  maxViews: 5,
}))

vi.mock('../../../api/aiJobs', () => ({
  useSubmitReceipt: () => ({ mutateAsync: h.submit, isPending: false }),
}))
vi.mock('../../../api/ai', () => ({
  useAIStatus: () => ({ data: { receipt_max_views: h.maxViews } }),
}))
vi.mock('react-hot-toast', () => ({ default: { success: h.success, error: h.error } }))

import { ReceiptScanTab } from './ReceiptScanTab'

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' })
const receipt = photo('receipt.jpg')
const pdf = new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })
const addAnother = () => screen.queryByRole('button', { name: /Add another photo/ })
const pick = (files: File[]) =>
  fireEvent.change(screen.getByLabelText('Receipt photos'), { target: { files } })

function renderTab(accountId: string | null, aiEnabled = true, files: File[] = [receipt]) {
  const onQueued = vi.fn()
  const { container } = render(
    <MemoryRouter>
      <ReceiptScanTab
        budgetId="b1"
        accountId={accountId}
        aiEnabled={aiEnabled}
        onQueued={onQueued}
        onClose={vi.fn()}
      />
    </MemoryRouter>
  )
  const input = container.querySelector('input[type="file"]')
  if (input) fireEvent.change(input, { target: { files } })
  return onQueued
}

const scan = () => screen.getByRole('button', { name: /Scan receipt/ })
/** The photos one scan sent, by name: jsdom Files all compare equal. */
const sent = (call = 0) =>
  (h.submit.mock.calls[call][0] as { files: File[] }).files.map((f) => f.name)

beforeEach(() => {
  let previews = 0
  URL.createObjectURL = vi.fn(() => `blob:preview-${++previews}`)
  URL.revokeObjectURL = vi.fn()
  h.submit.mockReset()
  h.submit.mockResolvedValue({ id: 'job-1' })
  h.success.mockClear()
  h.error.mockClear()
  h.maxViews = 5
})

describe('ReceiptScanTab', () => {
  it('queues into the chosen account and hands back at once', async () => {
    const onQueued = renderTab('acc-1')
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(h.submit).toHaveBeenCalledWith({ files: [receipt], accountId: 'acc-1' })
    expect(h.success).toHaveBeenCalledWith(
      expect.stringMatching(/show up in your transactions to review/),
      expect.anything()
    )
  })

  it('scans with no account, and says where it will wait', async () => {
    const onQueued = renderTab(null)
    expect(scan()).not.toBeDisabled()
    expect(screen.getByText(/waits in AI Activity until you pick one/)).toBeTruthy()
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(h.submit).toHaveBeenCalledWith({ files: [receipt], accountId: null })
  })

  it('keeps the photo when queuing fails', async () => {
    h.submit.mockRejectedValue(new Error('offline'))
    const onQueued = renderTab('acc-1')
    fireEvent.click(scan())
    await waitFor(() => expect(h.error).toHaveBeenCalled())
    expect(onQueued).not.toHaveBeenCalled()
    expect(scan()).toBeTruthy()
  })

  it('reads several photos as one receipt: one scan carrying all of them', async () => {
    const [top, bottom] = [photo('top.jpg'), photo('bottom.jpg')]
    const onQueued = renderTab('acc-1', true, [top, bottom])
    expect(screen.getAllByRole('img')).toHaveLength(2)
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(h.submit).toHaveBeenCalledWith({ files: [top, bottom], accountId: 'acc-1' })
    expect(sent()).toEqual(['top.jpg', 'bottom.jpg'])
  })

  it('adds a later photo to the same receipt, and drops a removed one', async () => {
    const [first, second, third] = [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')]
    const onQueued = renderTab('acc-1', true, [first])
    fireEvent.change(screen.getByLabelText('Receipt photos'), {
      target: { files: [second, third] },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo 2' }))
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(sent()).toEqual(['a.jpg', 'c.jpg'])
  })

  it('takes every dropped file, not only the first', async () => {
    const [front, back] = [photo('front.jpg'), photo('back.jpg')]
    const onQueued = renderTab('acc-1', true, [])
    fireEvent.drop(screen.getByText(/or drag or paste one here/).parentElement!, {
      dataTransfer: { files: [front, back] },
    })
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(sent()).toEqual(['front.jpg', 'back.jpg'])
  })

  it('stops offering another photo at the most one receipt is read from', () => {
    h.maxViews = 2
    renderTab('acc-1', true, [photo('a.jpg')])
    expect(addAnother()).toBeTruthy()
    pick([photo('b.jpg')])
    expect(screen.getAllByRole('img')).toHaveLength(2)
    expect(addAnother()).toBeNull()
  })

  it('takes no more photos than one receipt is read from', () => {
    h.maxViews = 2
    renderTab('acc-1', true, [photo('a.jpg'), photo('b.jpg'), photo('c.jpg')])
    expect(h.error).toHaveBeenCalledWith('One receipt is read from up to 2 photos')
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('refuses a PDF next to a photo when it is picked', async () => {
    const onQueued = renderTab('acc-1', true, [receipt])
    pick([pdf])
    expect(h.error).toHaveBeenCalledWith('A PDF is read on its own, not with photos')
    expect(screen.queryByText('statement.pdf')).toBeNull()
    fireEvent.click(scan())
    await waitFor(() => expect(onQueued).toHaveBeenCalled())
    expect(sent()).toEqual(['receipt.jpg'])
  })

  it('offers no second photo for a PDF', () => {
    renderTab('acc-1', true, [pdf])
    expect(screen.getByText('statement.pdf')).toBeTruthy()
    expect(addAnother()).toBeNull()
  })

  it('points at Settings when AI is not set up', () => {
    renderTab('acc-1', false)
    expect(screen.getByText(/Configure AI/)).toBeTruthy()
  })
})
