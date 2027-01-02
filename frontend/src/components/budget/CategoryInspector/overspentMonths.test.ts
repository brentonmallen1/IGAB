import { describe, expect, it } from 'vitest'
import { overspentMonths } from './overspentMonths'

const month = (available: number | null, partial_month = false) => ({ available, partial_month })

describe('overspentMonths', () => {
  it('counts the complete months that ended below zero', () => {
    expect(overspentMonths([month(-20), month(0), month(15), month(-0.01)])).toEqual({
      overspent: 2,
      of: 4,
    })
  })

  it('leaves the running month out of both numbers', () => {
    expect(overspentMonths([month(-20), month(-5, true)])).toEqual({ overspent: 1, of: 1 })
  })

  it('leaves out a month with no ending to read', () => {
    expect(overspentMonths([month(null), month(-5)])).toEqual({ overspent: 1, of: 1 })
  })

  it('reads the string decimals the API sends', () => {
    expect(overspentMonths([month('-5.00' as unknown as number)]).overspent).toBe(1)
  })
})
