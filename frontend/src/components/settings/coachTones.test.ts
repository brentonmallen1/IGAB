import { describe, expect, it } from 'vitest'
import { COACH_PROMISE, toneWording } from './coachTones'

describe('toneWording', () => {
  it.each(['gentle', 'balanced', 'blunt'])('has words for %s', (tone) => {
    const words = toneWording(tone)
    expect(words.label).not.toBe(tone)
    expect(words.desc.length).toBeGreaterThan(20)
  })

  it('shows a tone it does not know by its own name', () => {
    expect(toneWording('terse')).toEqual({ label: 'terse', desc: '' })
  })

  it('never describes a tone as giving a verdict', () => {
    for (const tone of ['gentle', 'balanced', 'blunt']) {
      expect(toneWording(tone).desc.toLowerCase()).not.toMatch(/should|tell you (what|whether)/)
    }
    expect(COACH_PROMISE).toContain('never says whether you should buy')
  })
})
