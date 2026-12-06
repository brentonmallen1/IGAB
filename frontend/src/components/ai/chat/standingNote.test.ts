import { describe, expect, it } from 'vitest'
import { standingNote } from './standingNote'

describe('standingNote', () => {
  it('says it cannot move money when it cannot', () => {
    expect(standingNote('none')).toBe(
      "Reads your budget and suggests. It can't move money or add to the wishlist."
    )
  })

  it('says changes wait for you when every one does', () => {
    expect(standingNote('confirm')).toContain('nothing happens until you confirm')
  })

  it('does not promise a confirmation a setting has switched off', () => {
    const note = standingNote('unasked')
    expect(note).toContain('without asking')
    expect(note).not.toContain('until you confirm')
  })

  it('promises nothing until the server has said, or says something new', () => {
    // "It can't move money" is the reassuring claim. It must not be what is
    // shown while the answer is unknown.
    for (const unknown of [undefined, null, '', 'everything']) {
      const note = standingNote(unknown)
      expect(note).toBe('Reads your budget and suggests.')
      expect(note).not.toContain("can't")
      expect(note).not.toContain('confirm')
    }
  })
})
