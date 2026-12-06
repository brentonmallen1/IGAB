import { describe, expect, it } from 'vitest'
import { mayClearOnEscape } from './escapeToClear'

const idle = { editing: false, overlayUp: false, claimed: false }

describe('mayClearOnEscape', () => {
  it('clears when nothing else wanted the key', () => {
    expect(mayClearOnEscape(idle)).toBe(true)
  })

  it('leaves the selection while an editor is cancelling', () => {
    expect(mayClearOnEscape({ ...idle, editing: true })).toBe(false)
  })

  it('leaves the selection while a dialog or sheet is closing', () => {
    expect(mayClearOnEscape({ ...idle, overlayUp: true })).toBe(false)
  })

  it('leaves the selection when a handler claimed the key', () => {
    expect(mayClearOnEscape({ ...idle, claimed: true })).toBe(false)
  })
})
