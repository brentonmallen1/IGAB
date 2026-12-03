import { describe, expect, it } from 'vitest'
import { askAgainOf, isMine } from './chatAskAgain'

const m = (id: string, role: string, content: string, user_id: string | null = 'me') => ({
  id,
  role,
  content,
  user_id,
})

describe('askAgainOf', () => {
  it('is the last answer, with the question it answered', () => {
    const chat = [
      m('u1', 'user', 'first?'),
      m('a1', 'assistant', '1'),
      m('u2', 'user', 'second?'),
      m('a2', 'assistant', '2'),
    ]
    expect(askAgainOf(chat, 'me')).toEqual({ answerId: 'a2', question: 'second?' })
  })

  it('is nothing when the chat ends on a question a failed turn never answered', () => {
    const chat = [m('u1', 'user', 'first?'), m('a1', 'assistant', '1'), m('u2', 'user', 'lost?')]
    expect(askAgainOf(chat, 'me')).toBeNull()
  })

  it('is nothing for someone else’s question', () => {
    const chat = [m('u1', 'user', 'theirs?', 'sam'), m('a1', 'assistant', '1')]
    expect(askAgainOf(chat, 'me')).toBeNull()
  })

  it('is nothing in an empty chat', () => {
    expect(askAgainOf([], 'me')).toBeNull()
  })
})

describe('isMine', () => {
  it('is a question you wrote, or one from before askers were recorded', () => {
    expect(isMine(m('u', 'user', 'q', 'me'), 'me')).toBe(true)
    expect(isMine(m('u', 'user', 'q', null), 'me')).toBe(true)
    expect(isMine(m('u', 'user', 'q', 'sam'), 'me')).toBe(false)
  })
})
