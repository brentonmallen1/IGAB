import { describe, expect, it } from 'vitest'
import { shortBy, spentBars, type SpentRow } from './assignedSpentView'

const bar = (over: Partial<SpentRow>) =>
  spentBars([
    {
      key: '2026-05-01',
      label: 'May 26',
      partial: false,
      assigned: 20,
      spent: 10,
      over: 0,
      available: 5,
      ...over,
    },
  ])[0]

describe('spentBars', () => {
  it('splits spending into what the envelope covered and what it did not', () => {
    expect(bar({ spent: 200, over: 30 })).toMatchObject({ within: 170, overPart: 30 })
  })

  it('draws no red in a month the envelope covered', () => {
    // Category History once drew every Spent bar red, so a category that
    // never overspent read as twelve months of bad news.
    expect(bar({ spent: 200, over: 0 })).toMatchObject({ within: 200, overPart: 0 })
  })

  it('never draws more red than was spent', () => {
    // An envelope can go short by money moved out of it, which is not spending.
    expect(bar({ spent: 20, over: 50 })).toMatchObject({ within: 0, overPart: 20 })
    expect(bar({ spent: -15, over: 50 })).toMatchObject({ within: -15, overPart: 0 })
  })
})

describe('shortBy', () => {
  it('is the part of Available below zero', () => {
    expect(shortBy(-20)).toBe(20)
    expect(shortBy(0)).toBe(0)
    expect(shortBy(250)).toBe(0)
  })

  it('is nothing for an income category, which holds no money', () => {
    expect(shortBy(null)).toBe(0)
  })
})
