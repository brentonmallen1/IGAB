import { describe, expect, it } from 'vitest'
import { upperFirst } from './upperFirst'

describe('upperFirst', () => {
  it('capitalises the first letter and leaves the rest', () => {
    expect(upperFirst('weekly')).toBe('Weekly')
    expect(upperFirst('cleared 3 · 2 to review')).toBe('Cleared 3 · 2 to review')
    expect(upperFirst('iPhone SE')).toBe('IPhone SE')
  })

  it('leaves an empty string empty', () => {
    // overviewMetrics used `said[0].toUpperCase()`, which throws on ''.
    expect(upperFirst('')).toBe('')
  })
})
