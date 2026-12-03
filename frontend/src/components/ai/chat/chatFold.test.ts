import { describe, expect, it } from 'vitest'
import { answersBefore, answersButLast } from './chatFold'

const chat = [
  { id: 'u1', role: 'user' },
  { id: 'a1', role: 'assistant' },
  { id: 'u2', role: 'user' },
  { id: 'a2', role: 'assistant' },
  { id: 's1', role: 'system' },
]

describe('chatFold', () => {
  it('a new question folds every answer before it, and nothing else', () => {
    expect(answersBefore(chat)).toEqual(['a1', 'a2'])
  })

  it('opening a stored chat leaves its last answer open', () => {
    expect(answersButLast(chat)).toEqual(['a1'])
  })

  it('a chat with one answer, or none, folds nothing on opening', () => {
    expect(answersButLast(chat.slice(0, 2))).toEqual([])
    expect(answersButLast([])).toEqual([])
  })
})
