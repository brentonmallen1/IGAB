import { describe, expect, it } from 'vitest'
import { oneReceiptRefusal, photosLeft } from './oneReceipt'

const photo = (name = 'a.jpg') => new File(['x'], name, { type: 'image/jpeg' })
const pdf = new File(['%PDF'], 'statement.pdf', { type: 'application/pdf' })

describe('oneReceiptRefusal', () => {
  it('takes photos up to the cap', () => {
    expect(oneReceiptRefusal([photo(), photo()], 2)).toBeNull()
  })

  it('refuses one photo past the cap', () => {
    expect(oneReceiptRefusal([photo(), photo(), photo()], 2)).toBe(
      'One receipt is read from up to 2 photos'
    )
  })

  it('takes a PDF alone and refuses it next to a photo', () => {
    expect(oneReceiptRefusal([pdf], 3)).toBeNull()
    expect(oneReceiptRefusal([photo(), pdf], 3)).toBe('A PDF is read on its own, not with photos')
  })

  it('takes anything while the cap is unknown', () => {
    expect(oneReceiptRefusal([photo(), photo(), photo()], Infinity)).toBeNull()
  })
})

describe('photosLeft', () => {
  it('counts down to zero and never below', () => {
    expect(photosLeft([photo()], 3)).toBe(2)
    expect(photosLeft([photo(), photo(), photo()], 3)).toBe(0)
    expect(photosLeft([photo(), photo(), photo(), photo()], 3)).toBe(0)
  })

  it('leaves no room beside a PDF', () => {
    expect(photosLeft([pdf], 3)).toBe(0)
  })
})
