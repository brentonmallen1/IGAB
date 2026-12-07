import { describe, expect, it } from 'vitest'
import type { BudgetMember } from '../../api/budgetMembers'
import {
  EVERYONE,
  HOUSEHOLD,
  effectiveOwner,
  isOwnedBy,
  ownerFilters,
  ownerLabel,
  ownerOptions,
} from './wishOwner'

const members: BudgetMember[] = [
  { user_id: 'u-jane', email: 'jane.doe@example.com', display_name: 'Jane Doe', role: 'owner' },
  { user_id: 'u-sam', email: 'sam.rivera@example.com', display_name: null, role: 'member' },
]

describe('ownerLabel', () => {
  it('names the household, a member by their label, and someone who left', () => {
    expect(ownerLabel(null, members)).toBe('Household')
    expect(ownerLabel('u-jane', members)).toBe('Jane Doe')
    expect(ownerLabel('u-sam', members)).toBe('sam.rivera@example.com')
    expect(ownerLabel('u-gone', members)).toBe('A former member')
  })
})

describe('ownerFilters', () => {
  it('is all items, the household, then each member', () => {
    // "All items", not "Everyone": beside Household it read as the same thing.
    expect(ownerFilters(members).map((o) => o.label)).toEqual([
      'All items',
      'Household',
      'Jane Doe',
      'sam.rivera@example.com',
    ])
  })
})

describe('effectiveOwner', () => {
  it('keeps everyone, the household and a current member', () => {
    expect(effectiveOwner(EVERYONE, members)).toBe(EVERYONE)
    expect(effectiveOwner(HOUSEHOLD, members)).toBe(HOUSEHOLD)
    expect(effectiveOwner('u-sam', members)).toBe('u-sam')
  })

  it('a remembered person no longer on the budget is everyone, not an empty list', () => {
    expect(effectiveOwner('u-gone', members)).toBe(EVERYONE)
  })
})

describe('isOwnedBy', () => {
  it('everyone takes all; the household takes only the unowned', () => {
    expect(isOwnedBy('u-jane', EVERYONE)).toBe(true)
    expect(isOwnedBy(null, HOUSEHOLD)).toBe(true)
    expect(isOwnedBy('u-jane', HOUSEHOLD)).toBe(false)
    expect(isOwnedBy('u-jane', 'u-jane')).toBe(true)
    expect(isOwnedBy(null, 'u-jane')).toBe(false)
  })
})

// The add form and the item's Whose each built this list, the "A former
// member" fallback written twice.
describe('ownerOptions', () => {
  const values = (current: string | null) => ownerOptions(members, current).map((o) => o.value)

  it('the household first, as a new item is the household’s, then each member', () => {
    expect(values('u-jane')).toEqual([HOUSEHOLD, 'u-jane', 'u-sam'])
    expect(values(null)).toEqual([HOUSEHOLD, 'u-jane', 'u-sam'])
    expect(ownerOptions(members, null)[0]).toEqual({ value: HOUSEHOLD, label: 'Household' })
  })

  it('an item of someone who left shows them, after the members', () => {
    expect(ownerOptions(members, 'u-gone')).toEqual([
      { value: HOUSEHOLD, label: 'Household' },
      { value: 'u-jane', label: 'Jane Doe' },
      { value: 'u-sam', label: ownerLabel('u-sam', members) },
      { value: 'u-gone', label: 'A former member' },
    ])
  })
})
