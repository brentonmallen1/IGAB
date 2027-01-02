import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentSpan, DATE_PRESETS, presetFor, wholeMonths } from './datePresets'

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
    expect(presetFor('year-to-date', day)).toBe('year-to-date')
    expect(presetFor('this-month', day)).toBe('this-month')
  })

  it('falls back to the dates when nothing was chosen', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    const august = { start: '2026-08-01', end: '2026-08-31' }
    expect(presetFor(null, august)).toBe('last-month')
  })

  it('keeps the choice past midnight, before its dates have moved on', () => {
    // Checked against its dates it read as Custom on the 1st, and every
    // by-the-month report fell back to twelve months.
    vi.setSystemTime(new Date(2026, 9, 1, 0, 5))
    const september = { start: '2026-06-01', end: '2026-08-31' }
    expect(presetFor('last-3', september)).toBe('last-3')
  })

  it('names nothing for dates typed in', () => {
    vi.setSystemTime(new Date(2026, 8, 17, 12))
    expect(presetFor(null, { start: '2026-02-03', end: '2026-02-09' })).toBeNull()
  })
})

describe('presetFor and All Time', () => {
  beforeEach(() => vi.setSystemTime(new Date(2026, 8, 17, 12)))
  const toToday = { start: '2024-03-05', end: '2026-09-17' }

  it('is All Time only once chosen, never because a range ends today', () => {
    expect(presetFor(null, toToday)).toBeNull()
    expect(presetFor('all-time', toToday)).toBe('all-time')
  })
})

/** The months a by-the-month report asks for. Its server windows end at the
 *  last complete month, so a period that does not is not one it can draw. */
describe('wholeMonths', () => {
  beforeEach(() => vi.setSystemTime(new Date(2026, 8, 17, 12)))

  it.each([
    ['last-3', 3],
    ['last-12', 12],
    ['last-60', 60],
  ] as const)('%s is %i', (id, months) => {
    expect(wholeMonths(id, '2020-01-01')).toBe(months)
  })

  it.each(['last-month', 'this-month', null] as const)('cannot draw %s', (id) => {
    expect(wholeMonths(id, '2020-01-01')).toBeNull()
  })

  it('counts Year to Date once the year holds three complete months', () => {
    expect(wholeMonths('year-to-date', '')).toBe(8)
    vi.setSystemTime(new Date(2026, 2, 31, 12))
    expect(wholeMonths('year-to-date', '')).toBeNull()
    vi.setSystemTime(new Date(2026, 3, 1, 12))
    expect(wholeMonths('year-to-date', '')).toBe(3)
  })

  it('counts All Time from its first month, within what the server takes', () => {
    expect(wholeMonths('all-time', '2024-03-01')).toBe(31)
    expect(wholeMonths('all-time', '2026-09-01')).toBe(3)
    expect(wholeMonths('all-time', '1900-01-01')).toBe(600)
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
