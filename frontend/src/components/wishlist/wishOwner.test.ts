import { describe, expect, it } from 'vitest'
import type { BudgetMember } from '../../api/budgetMembers'
import {
  EVERYONE,
  HOUSEHOLD,
  effectiveOwner,
  isOwnedBy,
  ownerFilters,
  ownerLabel,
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
  it('is everyone, each member, then the household', () => {
    expect(ownerFilters(members).map((o) => o.label)).toEqual([
      'Everyone',
      'Jane Doe',
      'sam.rivera@example.com',
      'Household',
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
