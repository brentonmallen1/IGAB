import { describe, expect, it } from 'vitest'
import { askedBefore, isRecallKey, recall } from './composerRecall'

const SENT = ['first', 'second', 'third']

describe('recall', () => {
  it('starts at the newest question going up', () => {
    expect(recall(SENT, null, 'up')).toEqual({ at: 2, text: 'third' })
  })

  it('walks back one at a time and stops at the oldest', () => {
    expect(recall(SENT, 2, 'up')).toEqual({ at: 1, text: 'second' })
    expect(recall(SENT, 0, 'up')).toEqual({ at: 0, text: 'first' })
  })

  it('comes forward going down, and empties the box past the newest', () => {
    expect(recall(SENT, 0, 'down')).toEqual({ at: 1, text: 'second' })
    expect(recall(SENT, 2, 'down')).toEqual({ at: null, text: '' })
  })

  it('leaves the keys alone with nothing to recall', () => {
    expect(recall([], null, 'up')).toBeNull()
    expect(recall(SENT, null, 'down')).toBeNull()
  })
})

describe('isRecallKey', () => {
  const key = (over: Partial<Parameters<typeof isRecallKey>[0]>) =>
    isRecallKey({
      direction: 'up',
      draft: '',
      recalled: null,
      caretStart: 0,
      caretEnd: 0,
      ...over,
    })

  it('recalls into an empty box', () => {
    expect(key({})).toBe(true)
  })

  it('never over something being typed', () => {
    expect(key({ draft: 'half a question', caretStart: 0 })).toBe(false)
    expect(key({ draft: 'third, edited', recalled: 'third' })).toBe(false)
  })

  it('keeps stepping while the recalled question is untouched', () => {
    expect(key({ draft: 'third', recalled: 'third', caretStart: 5, caretEnd: 5 })).toBe(true)
  })

  it('moves the caret instead inside a question of several lines', () => {
    const draft = 'line one\nline two'
    expect(key({ draft, recalled: draft, caretStart: 12, caretEnd: 12 })).toBe(false)
    expect(key({ draft, recalled: draft, caretStart: 3, caretEnd: 3 })).toBe(true)
    expect(key({ direction: 'down', draft, recalled: draft, caretStart: 3, caretEnd: 3 })).toBe(
      false
    )
    expect(key({ direction: 'down', draft, recalled: draft, caretStart: 12, caretEnd: 12 })).toBe(
      true
    )
  })

  it('down does nothing until something has been recalled', () => {
    expect(key({ direction: 'down' })).toBe(false)
  })
})

describe('askedBefore', () => {
  const msg = (role: string, content: string, user_id: string | null = 'me') => ({
    role,
    content,
    user_id,
  })

  it('is your questions, oldest first, not the answers', () => {
    const messages = [msg('user', 'a'), msg('assistant', 'x'), msg('user', 'b')]
    expect(askedBefore(messages, 'me', '')).toEqual(['a', 'b'])
  })

  it('leaves out what someone else in the household asked', () => {
    expect(askedBefore([msg('user', 'mine'), msg('user', 'theirs', 'sam')], 'me', '')).toEqual([
      'mine',
    ])
  })

  it('includes the question still being answered, once', () => {
    expect(askedBefore([msg('user', 'a')], 'me', 'b')).toEqual(['a', 'b'])
    expect(askedBefore([msg('user', 'a')], 'me', 'a')).toEqual(['a'])
  })

  it('drops a repeat in a row', () => {
    expect(askedBefore([msg('user', 'a'), msg('user', 'a')], 'me', '')).toEqual(['a'])
  })
})
