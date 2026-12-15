/**
 * One check for every picker, drop zone and paste handler. Five loops wrote
 * it before; the register's paper clip had no size check at all, so an
 * oversized photo was sent and came back as "failed to upload".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: toastError }) }))
vi.mock('./client', () => ({ apiClient: {} }))

import { MAX_ATTACHMENT_BYTES, acceptAttachable, attachRejection } from './attachments'

function file(name: string, type: string, size = 10): File {
  const f = new File(['x'], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

beforeEach(() => toastError.mockReset())

describe('attachRejection', () => {
  it('accepts an image and a PDF', () => {
    expect(attachRejection(file('r.jpg', 'image/jpeg'))).toBeNull()
    expect(attachRejection(file('bill.pdf', 'application/pdf'))).toBeNull()
  })

  it('names a file that is neither an image nor a PDF', () => {
    expect(attachRejection(file('notes.txt', 'text/plain'))).toBe(
      'notes.txt is not an image or PDF'
    )
  })

  it('names a file over the ceiling, and accepts one exactly at it', () => {
    expect(attachRejection(file('big.jpg', 'image/jpeg', MAX_ATTACHMENT_BYTES + 1))).toBe(
      'big.jpg is too large (max 20MB)'
    )
    expect(attachRejection(file('edge.jpg', 'image/jpeg', MAX_ATTACHMENT_BYTES))).toBeNull()
  })
})

describe('acceptAttachable', () => {
  it('keeps the good files in order and toasts each rejected one', () => {
    // Given a photo, a text file, an oversized photo and a PDF
    const photo = file('a.jpg', 'image/jpeg')
    const pdf = file('b.pdf', 'application/pdf')
    const picked = [
      photo,
      file('c.txt', 'text/plain'),
      file('d.jpg', 'image/jpeg', MAX_ATTACHMENT_BYTES + 1),
      pdf,
    ]

    // When they are accepted
    const accepted = acceptAttachable(picked)

    // Then the photo and PDF remain, and each rejection was said aloud
    expect(accepted).toEqual([photo, pdf])
    expect(toastError.mock.calls).toEqual([
      ['c.txt is not an image or PDF'],
      ['d.jpg is too large (max 20MB)'],
    ])
  })

  it('takes nothing from an empty pick and says nothing', () => {
    expect(acceptAttachable([])).toEqual([])
    expect(toastError).not.toHaveBeenCalled()
  })
})
