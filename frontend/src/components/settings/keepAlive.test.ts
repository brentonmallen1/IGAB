import { describe, expect, it } from 'vitest'
import shared from '../../../../shared/ai_keep_alive.json'
import { KEEP_ALIVE_CHOICES, KEEP_ALIVE_DEFAULT, KEEP_ALIVE_SETTING } from './keepAlive'

describe('keep-alive choices', () => {
  // `shared/ai_keep_alive.json` is also read by the backend's
  // test_keep_alive.py against igab/ai/keep_alive.py, so a choice added on
  // one side fails the other suite.
  it('labels exactly the choices the server allows, in order', () => {
    expect(KEEP_ALIVE_CHOICES.map((c) => c.value)).toEqual(shared.choices)
  })

  it('names the same setting and default', () => {
    expect(KEEP_ALIVE_SETTING).toBe(shared.setting)
    expect(KEEP_ALIVE_DEFAULT).toBe(shared.default)
  })
})
