import { describe, expect, it } from 'vitest'
import { chatFill } from './chatFill'

const reading = (fill: number | null, nearlyFull = false) => ({ fill, nearlyFull })

describe('chatFill', () => {
  it('has no reading for a chat nothing has measured', () => {
    expect(chatFill({ live: null, stored: null })).toBeNull()
    expect(chatFill({ live: null, stored: reading(null) })).toBeNull()
  })

  it("shows the server's reading as a whole percentage", () => {
    expect(chatFill({ live: null, stored: reading(0.18) })).toEqual({
      percent: 18,
      tone: 'ok',
      label: '18% full',
    })
    expect(chatFill({ live: null, stored: reading(0.756) })?.percent).toBe(76)
  })

  it('shows an empty reading as empty, not as missing', () => {
    expect(chatFill({ live: null, stored: reading(0) })?.percent).toBe(0)
  })

  it('shows no meter for a reading that is not a number, never "NaN% full"', () => {
    // What a server one version behind sends: no `fill` at all.
    const old = {} as { fill: number | null; nearlyFull: boolean }
    expect(chatFill({ live: null, stored: old })).toBeNull()
    expect(chatFill({ live: null, stored: reading(Number.NaN) })).toBeNull()
    // And it falls through to a reading that is one.
    expect(chatFill({ live: old, stored: reading(0.25) })?.label).toBe('25% full')
  })

  it('keeps the bar inside its track', () => {
    expect(chatFill({ live: null, stored: reading(1.4) })?.percent).toBe(100)
    expect(chatFill({ live: null, stored: reading(-0.2) })?.percent).toBe(0)
  })

  it('prefers the answer that just arrived to the stored reading', () => {
    expect(chatFill({ live: reading(0.5), stored: reading(0.1) })?.percent).toBe(50)
  })

  it('falls back to the stored reading when the live one was not measured', () => {
    expect(chatFill({ live: reading(null), stored: reading(0.1) })?.percent).toBe(10)
  })

  it("warns on the server's verdict and holds no threshold of its own", () => {
    // The verdict is also what makes the server summarise on the next turn,
    // so a second opinion here could only disagree with what will happen.
    expect(chatFill({ live: null, stored: reading(0.99, false) })?.tone).toBe('ok')
    expect(chatFill({ live: null, stored: reading(0.5, true) })?.tone).toBe('warn')
  })

  it('takes the verdict from the same reading as the figure', () => {
    expect(chatFill({ live: reading(0.9, true), stored: reading(0.1, false) })?.tone).toBe('warn')
    expect(chatFill({ live: reading(0.2, false), stored: reading(0.9, true) })?.tone).toBe('ok')
  })
})
