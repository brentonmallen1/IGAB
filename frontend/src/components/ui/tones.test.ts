import { describe, expect, it } from 'vitest'
import { TONE_EDGE, TONE_SOLID, TONE_TINT, TONE_WASH } from './tones'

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

/**
 * A solid badge (one on a picture) prints the inverse text on the tone
 * itself — the pair contrast.test.ts measures as "solid Badge" in every
 * theme — and neutral prints body text on the raised surface.
 */
describe('the solid tone', () => {
  for (const [tone, classes] of Object.entries(TONE_SOLID)) {
    it(`${tone} fills with its own colour and reads in a measured pair`, () => {
      if (tone === 'neutral') {
        expect(classes.split(' ')).toEqual(expect.arrayContaining(['bg-raised', 'text-fg']))
      } else {
        expect(classes.split(' ')).toEqual(
          expect.arrayContaining([`bg-${tone}`, 'text-fg-inverse'])
        )
      }
    })
  }
})
