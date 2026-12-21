/**
 * The compact receipt — what a phone shows in place of the pane, so the
 * review form keeps the screen. One tap must still reach the whole receipt.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const url = vi.hoisted(() => ({ value: 'blob:receipt' as string | undefined }))

vi.mock('../../api/attachments', () => ({
  // One URL per photo, so a test can tell which one is drawn.
  useAttachmentUrl: (id: string) => ({ data: url.value && `${url.value}#${id}` }),
}))
vi.mock('../attachments/Lightbox', () => ({
  Lightbox: ({ src }: { src: string }) => <div data-testid="lightbox" data-src={src} />,
}))

import { ReceiptPane } from './ReceiptPane'

afterEach(() => {
  url.value = 'blob:receipt'
  vi.restoreAllMocks()
})

describe('ReceiptPane compact', () => {
  it('draws a button, not the image', () => {
    render(<ReceiptPane attachmentIds={['att-1']} contentType="image/jpeg" compact />)
    expect(screen.getByRole('button', { name: 'View receipt' })).toBeInTheDocument()
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('opens the full-screen viewer on a tap', () => {
    render(<ReceiptPane attachmentIds={['att-1']} contentType="image/jpeg" compact />)
    fireEvent.click(screen.getByRole('button', { name: 'View receipt' }))
    expect(screen.getByTestId('lightbox')).toHaveAttribute('data-src', 'blob:receipt#att-1')
  })

  it('opens a PDF in its own tab, which the viewer cannot draw', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<ReceiptPane attachmentIds={['att-1']} contentType="application/pdf" compact />)
    fireEvent.click(screen.getByRole('button', { name: /View receipt/ }))
    expect(open).toHaveBeenCalledWith('blob:receipt#att-1', '_blank')
    expect(screen.queryByTestId('lightbox')).toBeNull()
  })

  it('waits, disabled, until the receipt has loaded', () => {
    url.value = undefined
    render(<ReceiptPane attachmentIds={['att-1']} compact />)
    expect(screen.getByRole('button', { name: /Loading receipt/ })).toBeDisabled()
  })
})

describe('ReceiptPane with several photos', () => {
  it('shows the first photo and switches to another', () => {
    render(<ReceiptPane attachmentIds={['att-1', 'att-2']} contentType="image/jpeg" />)
    expect(screen.getByRole('img')).toHaveAccessibleName('Receipt, photo 1 of 2')
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:receipt#att-1')
    fireEvent.click(screen.getByRole('radio', { name: 'Photo 2' }))
    expect(screen.getByRole('img')).toHaveAccessibleName('Receipt, photo 2 of 2')
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:receipt#att-2')
  })

  it('draws no switch for one photo', () => {
    render(<ReceiptPane attachmentIds={['att-1']} contentType="image/jpeg" />)
    expect(screen.queryByRole('radio')).toBeNull()
  })
})
