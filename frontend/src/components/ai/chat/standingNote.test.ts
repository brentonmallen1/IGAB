import { describe, expect, it } from 'vitest'
import { standingNote } from './standingNote'

describe('standingNote', () => {
  it('says it cannot move money when it cannot', () => {
    expect(standingNote('none')).toBe("Reads your budget and suggests. It can't move money.")
  })

  it('says changes wait for you when every one does', () => {
    expect(standingNote('confirm')).toContain('nothing happens until you confirm')
  })

  it('does not promise a confirmation a setting has switched off', () => {
    const note = standingNote('unasked')
    expect(note).toContain('without asking')
    expect(note).not.toContain('until you confirm')
  })

  it('is the strictest line until the server has said, or says something new', () => {
    for (const unknown of [undefined, null, '', 'everything']) {
      expect(standingNote(unknown)).toBe(standingNote('none'))
    }
  })
})
