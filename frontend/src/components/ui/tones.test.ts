import { describe, expect, it } from 'vitest'
import { TONE_EDGE, TONE_TINT, TONE_WASH } from './tones'

/**
 * TONE_TINT is the number contrast.test.ts holds every theme to. The wash
 * classes have to be written out in full for Tailwind to see them, so this
 * is what keeps them saying the same number.
 */
describe('the tone wash', () => {
  for (const [tone, classes] of Object.entries(TONE_WASH)) {
    if (tone === 'neutral') continue
    it(`${tone} washes at TONE_TINT and edges at TONE_EDGE`, () => {
      expect(classes).toContain(`bg-${tone}/${TONE_TINT}`)
      expect(classes).toContain(`border-${tone}/${TONE_EDGE}`)
    })
  }
})
