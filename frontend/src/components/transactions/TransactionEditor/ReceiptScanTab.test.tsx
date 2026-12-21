/**
 * The desktop scan is the phone's hand-off: queue the receipt and close.
 * It used to require an account (a greyed-out Scan with nothing saying why)
 * and then sit polling the job until the model finished.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ submit: vi.fn(), success: vi.fn(), error: vi.fn() }))

vi.mock('../../../api/aiJobs', () => ({
  useSubmitReceipt: () => ({ mutateAsync: h.submit, isPending: false }),
}))
vi.mock('react-hot-toast', () => ({ default: { success: h.success, error: h.error } }))

import { ReceiptScanTab } from './ReceiptScanTab'

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' })
const receipt = photo('receipt.jpg')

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

  it('points at Settings when AI is not set up', () => {
    renderTab('acc-1', false)
    expect(screen.getByText(/Configure AI/)).toBeTruthy()
  })
})
