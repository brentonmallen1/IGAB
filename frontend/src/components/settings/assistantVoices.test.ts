import { describe, expect, it } from 'vitest'
import { SAMPLE_QUESTIONS, sampleAnswer, voiceWording } from './assistantVoices'

const VOICES = ['steady', 'warm', 'playful', 'dry', 'cheer', 'plain']

describe('assistantVoices', () => {
  it('words every voice the server serves', () => {
    for (const v of VOICES) expect(voiceWording(v).desc).not.toBe('')
  })

  it('shows a voice a newer server adds by its own name', () => {
    expect(voiceWording('pirate')).toEqual({ label: 'pirate', desc: '' })
  })

  it('every voice answers every sample question differently, at every directness', () => {
    for (const q of SAMPLE_QUESTIONS) {
      for (const tone of ['gentle', 'balanced', 'blunt']) {
        const answers = VOICES.map((v) => sampleAnswer(q.id, v, tone))
        expect(new Set(answers).size).toBe(VOICES.length)
      }
    }
  })

  it('gentle asks, balanced stops at the options, blunt says the one figure', () => {
    const gentle = sampleAnswer('dinner', 'steady', 'gentle')
    const balanced = sampleAnswer('dinner', 'steady', 'balanced')
    expect(gentle.startsWith(balanced)).toBe(true)
    expect(gentle.endsWith('?')).toBe(true)
    expect(sampleAnswer('dinner', 'steady', 'blunt')).not.toContain('\n')
  })
})
