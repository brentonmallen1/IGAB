import { describe, expect, it } from 'vitest'
import { ACTION_KINDS, ACTION_MODES, actionMode, appliesUnasked } from './aiActions'

describe('actionMode', () => {
  it('is the stored mode', () => {
    for (const { value } of ACTION_MODES) expect(actionMode(value)).toBe(value)
  })

  it('asks when nothing is stored, or something unknown is', () => {
    expect(actionMode(undefined)).toBe('ask')
    expect(actionMode('')).toBe('ask')
    expect(actionMode('yes')).toBe('ask')
  })
})

describe('appliesUnasked', () => {
  it('is false while every kind asks or is off', () => {
    expect(appliesUnasked(['ask', 'never', 'ask'])).toBe(false)
  })

  it('is true once one kind can go ahead without a confirmation', () => {
    expect(appliesUnasked(['ask', 'always', 'never'])).toBe(true)
    // Asking once is not asking every time.
    expect(appliesUnasked(['ask', 'ask_once', 'ask'])).toBe(true)
  })
})

describe('the kinds listed', () => {
  it('are the three the server defines, by their settings keys', () => {
    expect(ACTION_KINDS.map((k) => k.key)).toEqual([
      'ai_action_move_money',
      'ai_action_set_assigned',
      'ai_action_cover_overspending',
    ])
  })
})
