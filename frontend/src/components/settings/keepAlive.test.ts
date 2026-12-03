import { describe, expect, it } from 'vitest'
import shared from '../../../../shared/ai_keep_alive.json'
import {
  KEEP_ALIVE_CHOICES,
  KEEP_ALIVE_DEFAULT,
  KEEP_ALIVE_SETTING,
  shownKeepAlive,
} from './keepAlive'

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

  // The select used to show the first option ("5 minutes") for a stored value
  // the server sends as the default.
  it('shows a value outside the choices as the default the server sends', () => {
    expect(shownKeepAlive('2 days')).toBe(KEEP_ALIVE_DEFAULT)
    expect(shownKeepAlive(undefined)).toBe(KEEP_ALIVE_DEFAULT)
    expect(shownKeepAlive('')).toBe(KEEP_ALIVE_DEFAULT)
    expect(shownKeepAlive('1h')).toBe('1h')
    expect(shownKeepAlive('ollama')).toBe('ollama')
  })
})
