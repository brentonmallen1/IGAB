import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentSpan, DATE_PRESETS, presetFor } from './datePresets'

const ctx = { earliest: '2020-03-01' }

function spanOf(id: string) {
  return DATE_PRESETS.find((p) => p.id === id)!.span(ctx)
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => vi.useRealTimers())

describe('Year to Date', () => {
  it('is January 1 through today', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    expect(spanOf('year-to-date')).toEqual({ start: '2026-01-01', end: '2026-09-17' })
  })

  it('is one day on January 1, not the year that just ended', () => {
    vi.setSystemTime(new Date(2027, 0, 1, 12))
    expect(spanOf('year-to-date')).toEqual({ start: '2027-01-01', end: '2027-01-01' })
  })
})

describe('presetFor', () => {
  it('names the preset that was chosen when two share the same dates', () => {
    // On January 1 both are that one day; the picker lit the first.
    vi.setSystemTime(new Date(2027, 0, 1, 12))
    const day = { start: '2027-01-01', end: '2027-01-01' }
    expect(presetFor(DATE_PRESETS, 'year-to-date', day, ctx)).toBe('year-to-date')
    expect(presetFor(DATE_PRESETS, 'this-month', day, ctx)).toBe('this-month')
  })

  it('falls back to the dates when nothing was chosen', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    const august = { start: '2026-08-01', end: '2026-08-31' }
    expect(presetFor(DATE_PRESETS, null, august, ctx)).toBe('last-month')
  })

  it('does not name a choice its dates no longer match', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    const other = { start: '2026-02-03', end: '2026-02-09' }
    expect(presetFor(DATE_PRESETS, 'year-to-date', other, ctx)).toBeNull()
  })
})

describe('currentSpan', () => {
  it('moves a stored preset on to today', () => {
    vi.setSystemTime(new Date(2026, 8, 18, 12))
    const yesterday = { start: '2026-01-01', end: '2026-09-17' }
    expect(currentSpan('year-to-date', yesterday)).toEqual({
      start: '2026-01-01',
      end: '2026-09-18',
    })
  })

  it('keeps the start All Time was stored with', () => {
    vi.setSystemTime(new Date(2026, 8, 18, 12))
    expect(currentSpan('all-time', { start: '2020-03-01', end: '2026-09-17' })).toEqual({
      start: '2020-03-01',
      end: '2026-09-18',
    })
  })

  it('leaves a custom range, and a name it does not know, alone', () => {
    const range = { start: '2026-02-03', end: '2026-02-09' }
    expect(currentSpan(null, range)).toEqual(range)
    expect(currentSpan('last-year', range)).toEqual(range)
  })
})
