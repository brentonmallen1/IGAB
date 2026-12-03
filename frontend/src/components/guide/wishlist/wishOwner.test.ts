import { describe, expect, it } from 'vitest'
import type { BudgetMember } from '../../../api/budgetMembers'
import type { Wish } from '../../../api/wishlist'
import {
  EVERYONE,
  HOUSEHOLD,
  byOwner,
  ownerChoices,
  ownerFilters,
  ownerLabel,
  sharedBudget,
} from './wishOwner'

const jane: BudgetMember = {
  user_id: 'u-jane',
  email: 'jane@example.com',
  display_name: 'Jane Doe',
  role: 'owner',
}
const sam: BudgetMember = {
  user_id: 'u-sam',
  email: 'sam@example.com',
  display_name: null,
  role: 'member',
}
const wish = (name: string, owner: string | null) => ({ name, owner_user_id: owner }) as Wish

describe('wishOwner', () => {
  it('shows owners only on a budget more than one person uses', () => {
    expect(sharedBudget(undefined)).toBe(false)
    expect(sharedBudget([jane])).toBe(false)
    expect(sharedBudget([jane, sam])).toBe(true)
  })

  it('names the owner the way the app names people', () => {
    expect(ownerLabel('u-jane', [jane, sam])).toBe('Jane Doe')
    expect(ownerLabel('u-sam', [jane, sam])).toBe('sam@example.com')
    expect(ownerLabel(null, [jane, sam])).toBe('Household')
    expect(ownerLabel('u-gone', [jane, sam])).toBe('A former member')
  })

  it('offers each member and then the household', () => {
    expect(ownerChoices([jane, sam]).map((c) => c.value)).toEqual(['u-jane', 'u-sam', ''])
    expect(ownerFilters([jane, sam]).map((c) => c.value)).toEqual([
      EVERYONE,
      'u-jane',
      'u-sam',
      HOUSEHOLD,
    ])
  })

  it('narrows the list to one person, or to the household', () => {
    const list = [wish('Kayak', 'u-jane'), wish('Grinder', 'u-sam'), wish('Sofa', null)]
    expect(byOwner(list, EVERYONE)).toHaveLength(3)
    expect(byOwner(list, 'u-sam').map((w) => w.name)).toEqual(['Grinder'])
    expect(byOwner(list, HOUSEHOLD).map((w) => w.name)).toEqual(['Sofa'])
  })
})
