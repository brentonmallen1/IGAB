import { describe, expect, it } from 'vitest'
import shared from '../../../../shared/ai_action_kinds.json'
import { ACTION_KIND_IDS } from '../../api/aiChat'
import {
  ACTIONS_ENABLED_KEY,
  ACTION_KINDS,
  ACTION_MODE_LABELS,
  actionSettingKey,
} from './aiActions'

describe("the kinds of change, against the server's list", () => {
  // `shared/ai_action_kinds.json` is also read by the backend's
  // test_ai_action_rules.py, which holds it to `ai/actions.py`. So the two
  // sides cannot come to list different kinds without one suite failing.
  it('lists exactly the kinds the server defines, in its order', () => {
    expect([...ACTION_KIND_IDS]).toEqual(shared.kinds)
  })

  it('spells each settings key the way the server does', () => {
    expect(ACTION_KINDS.map((k) => k.key)).toEqual(
      shared.kinds.map((kind) => shared.setting_prefix + kind)
    )
    expect(actionSettingKey('add_wish')).toBe('ai_action_add_wish')
    expect(ACTIONS_ENABLED_KEY).toBe(shared.enabled_setting)
  })

  it('has a label and a description for every kind', () => {
    for (const kind of ACTION_KINDS) {
      expect(kind.label).toBeTruthy()
      expect(kind.desc).toBeTruthy()
    }
  })
})

describe('the modes', () => {
  it('has a label for each mode the server defines', () => {
    expect(Object.keys(ACTION_MODE_LABELS)).toEqual(['ask', 'ask_once', 'always', 'never'])
  })
})
