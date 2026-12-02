import { describe, expect, it } from 'vitest'
import { chatFill } from './chatFill'

const at = 0.8

describe('chatFill', () => {
  it('has no reading for a chat nothing has measured', () => {
    expect(chatFill({ live: null, stored: null, nearlyFullAt: at })).toBeNull()
    expect(
      chatFill({ live: null, stored: { tokens: null, window: null }, nearlyFullAt: at })
    ).toBeNull()
    expect(
      chatFill({ live: null, stored: { tokens: 0, window: 4096 }, nearlyFullAt: at })
    ).toBeNull()
    expect(
      chatFill({ live: null, stored: { tokens: 900, window: 0 }, nearlyFullAt: at })
    ).toBeNull()
  })

  it('divides the served tokens by the served window', () => {
    expect(
      chatFill({ live: null, stored: { tokens: 5898, window: 32768 }, nearlyFullAt: at })
    ).toEqual({ percent: 18, tone: 'ok', label: '18% full' })
  })

  it('prefers the answer that just arrived to the stored reading', () => {
    const fill = chatFill({
      live: { tokens: 16384, window: 32768 },
      stored: { tokens: 3277, window: 32768 },
      nearlyFullAt: at,
    })
    expect(fill?.percent).toBe(50)
  })

  it('falls back to the stored reading when the live one was not measured', () => {
    const fill = chatFill({
      live: { tokens: null, window: 32768 },
      stored: { tokens: 3277, window: 32768 },
      nearlyFullAt: at,
    })
    expect(fill?.percent).toBe(10)
  })

  it("warns from the server's threshold, inclusive", () => {
    const tone = (tokens: number) =>
      chatFill({ live: null, stored: { tokens, window: 1000 }, nearlyFullAt: at })?.tone
    expect(tone(799)).toBe('ok')
    expect(tone(800)).toBe('warn')
    expect(tone(950)).toBe('warn')
  })

  it('never warns without a threshold to warn from', () => {
    expect(
      chatFill({ live: null, stored: { tokens: 990, window: 1000 }, nearlyFullAt: null })?.tone
    ).toBe('ok')
  })

  it('caps at full', () => {
    const fill = chatFill({ live: null, stored: { tokens: 5000, window: 4096 }, nearlyFullAt: at })
    expect(fill).toEqual({ percent: 100, tone: 'warn', label: '100% full' })
  })
})
