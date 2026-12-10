import { describe, expect, it } from 'vitest'
import { monthsOfCredits } from './propertySettingsView'

describe('monthsOfCredits', () => {
  it('is nothing when nothing is spent on a schedule, or the balance is unknown', () => {
    expect(monthsOfCredits(200, 0)).toBeNull()
    expect(monthsOfCredits(null, 13)).toBeNull()
  })

  it('counts whole months, rounded down', () => {
    expect(monthsOfCredits(40, 13)).toBe('3 months')
    expect(monthsOfCredits(13, 13)).toBe('1 month')
    expect(monthsOfCredits(12, 13)).toBe('less than a month')
  })

  it('stops counting at a year', () => {
    expect(monthsOfCredits(237, 3)).toBe('over a year')
  })
})
