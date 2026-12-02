import { describe, expect, it } from 'vitest'
import { ACTION_KINDS, ACTION_MODE_LABELS } from './aiActions'

describe('the wording for the permission settings', () => {
  it('names each kind by its settings key', () => {
    expect(ACTION_KINDS.map((k) => k.key)).toEqual([
      'ai_action_move_money',
      'ai_action_set_assigned',
      'ai_action_cover_overspending',
      'ai_action_add_wish',
    ])
  })

  it('has a label for each mode the server defines', () => {
    expect(Object.keys(ACTION_MODE_LABELS)).toEqual(['ask', 'ask_once', 'always', 'never'])
  })
})
