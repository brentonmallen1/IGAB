import { describe, expect, it } from 'vitest'
import { availableHint, withHints } from './categoryHints'

/**
 * Every category picker shows an envelope's Available through these two, so
 * the register cell, the editor, the split editors, bulk categorize,
 * quick-add, the AI review row and Move Money format and tone it one way.
 * Only quick-add on a phone showed balances before.
 */
describe('availableHint — an Available as a picker figure', () => {
  const money = (n: number) => `$${n.toFixed(2)}`

  it('shows a funded envelope plainly', () => {
    expect(availableHint(240, money)).toEqual({ hint: '$240.00' })
  })

  it('shows zero as a figure, not as nothing', () => {
    expect(availableHint(0, money)).toEqual({ hint: '$0.00' })
  })

  it('tones an overspent envelope as a deficit', () => {
    expect(availableHint(-12.5, money)).toEqual({ hint: '$-12.50', hintTone: 'negative' })
  })

  it('shows nothing for an Income category, whose Available is served null', () => {
    expect(availableHint(null, money)).toBeUndefined()
  })

  it('shows nothing while the month has not loaded', () => {
    expect(availableHint(undefined, money)).toBeUndefined()
  })
})

describe('withHints — attaching figures to options', () => {
  const options = [
    { id: 'groceries', label: 'Groceries', group: 'Everyday' },
    { id: 'salary', label: 'Salary', group: 'Income' },
  ]

  it('gives each option its own hint and leaves the hintless alone', () => {
    const hinted = withHints(options, (id) =>
      id === 'groceries' ? { hint: '$-4.00', hintTone: 'negative' } : undefined
    )
    expect(hinted).toEqual([
      {
        id: 'groceries',
        label: 'Groceries',
        group: 'Everyday',
        hint: '$-4.00',
        hintTone: 'negative',
      },
      { id: 'salary', label: 'Salary', group: 'Income' },
    ])
  })

  it('returns the options unchanged with no hintOf (a picker that is closed)', () => {
    expect(withHints(options, undefined)).toBe(options)
  })
})
