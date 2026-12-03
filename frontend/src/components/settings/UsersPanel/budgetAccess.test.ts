import { describe, expect, it } from 'vitest'
import type { BudgetMember } from '../../../api/budgetMembers'
import type { Budget } from '../../../types'
import {
  accessChanges,
  accessRows,
  budgetsLine,
  budgetsOf,
  defaultNewPersonBudgets,
  ownedBudgets,
  partialSaveMessage,
} from './budgetAccess'

function budget(id: string, name: string, role: Budget['role']): Budget {
  return {
    id,
    name,
    role,
    currency_code: 'USD',
    number_format: 'comma_dot',
    date_format: 'mdy',
    time_format: '12h',
    funding_day: 1,
  }
}

function member(user_id: string, role: BudgetMember['role']): BudgetMember {
  return { user_id, email: `${user_id}@example.com`, display_name: null, role }
}

// Jane owns Household and Trip fund, and uses Sam's Garden budget.
const BUDGETS = [
  budget('household', 'Household', 'owner'),
  budget('trip', 'Trip fund', 'owner'),
  budget('garden', 'Garden', 'member'),
]
const MEMBERS: Record<string, BudgetMember[]> = {
  household: [member('jane', 'owner'), member('sam', 'member')],
  trip: [member('jane', 'owner')],
  garden: [member('sam', 'owner'), member('jane', 'member')],
}

describe('budgetsOf', () => {
  it("lists a person's budgets with their role, in the budget list's order", () => {
    expect(budgetsOf('sam', BUDGETS, MEMBERS)).toEqual([
      { id: 'household', name: 'Household', role: 'member' },
      { id: 'garden', name: 'Garden', role: 'owner' },
    ])
  })

  it('is empty for someone on none of them', () => {
    expect(budgetsOf('newcomer', BUDGETS, MEMBERS)).toEqual([])
  })

  it('skips a budget whose members have not loaded', () => {
    expect(budgetsOf('sam', BUDGETS, { garden: MEMBERS.garden })).toEqual([
      { id: 'garden', name: 'Garden', role: 'owner' },
    ])
  })
})

describe('ownedBudgets', () => {
  it('offers only the budgets you own', () => {
    expect(ownedBudgets(BUDGETS).map((b) => b.id)).toEqual(['household', 'trip'])
  })
})

describe('defaultNewPersonBudgets', () => {
  it('ticks the budget you are in when you own it', () => {
    expect(defaultNewPersonBudgets(BUDGETS, 'trip')).toEqual(['trip'])
  })

  it('ticks nothing when the budget you are in is not yours to give', () => {
    expect(defaultNewPersonBudgets(BUDGETS, 'garden')).toEqual([])
    expect(defaultNewPersonBudgets(BUDGETS, null)).toEqual([])
  })
})

describe('accessRows', () => {
  it('has a row per budget you own, ticked where they are a member', () => {
    const { rows, ticked } = accessRows('sam', BUDGETS, MEMBERS)
    expect(rows).toEqual([
      { id: 'household', name: 'Household', isOwner: false },
      { id: 'trip', name: 'Trip fund', isOwner: false },
    ])
    expect(ticked).toEqual(['household'])
  })

  it('marks a budget the person owns as locked', () => {
    const shared = { ...MEMBERS, trip: [member('jane', 'owner'), member('sam', 'owner')] }
    const { rows, ticked } = accessRows('sam', BUDGETS, shared)
    expect(rows.find((r) => r.id === 'trip')?.isOwner).toBe(true)
    expect(ticked).toEqual(['household', 'trip'])
  })
})

describe('accessChanges', () => {
  const rows = [
    { id: 'household', name: 'Household', isOwner: false },
    { id: 'trip', name: 'Trip fund', isOwner: false },
    { id: 'theirs', name: 'Theirs', isOwner: true },
  ]

  it('adds what was ticked and removes what was unticked', () => {
    expect(accessChanges(rows, ['household'], ['trip'])).toEqual({
      add: ['trip'],
      remove: ['household'],
    })
  })

  it('sends nothing when nothing changed', () => {
    expect(accessChanges(rows, ['household'], ['household'])).toEqual({ add: [], remove: [] })
  })

  it("never removes an owner's budget", () => {
    expect(accessChanges(rows, ['theirs'], [])).toEqual({ add: [], remove: [] })
  })
})

describe('partialSaveMessage', () => {
  const rows = [
    { id: 'household', name: 'Household', isOwner: false },
    { id: 'trip', name: 'Trip fund', isOwner: false },
  ]

  // A save that added Household and then failed on Trip fund used to leave
  // the dialog open on its first snapshot, so the next Save re-sent Household
  // and got a 409. It now says what went through.
  it('names what went through and what did not', () => {
    expect(partialSaveMessage(rows, ['household'], 'trip', 'Already a member')).toBe(
      'Changed Household. Trip fund was not changed: Already a member'
    )
  })

  it('says only what failed when nothing went through', () => {
    expect(partialSaveMessage(rows, [], 'trip', 'Network Error')).toBe(
      'Trip fund was not changed: Network Error'
    )
  })
})

describe('budgetsLine', () => {
  const some = [{ id: 'household', name: 'Household', role: 'member' as const }]

  it('lists the budgets a person is on', () => {
    expect(budgetsLine(some, { isActive: true, membersFailed: false })).toEqual({
      kind: 'some',
      budgets: some,
    })
  })

  it('warns about an active person with none', () => {
    expect(budgetsLine([], { isActive: true, membersFailed: false })).toEqual({
      kind: 'none',
      warn: true,
    })
  })

  it('does not warn about a deactivated account', () => {
    expect(budgetsLine([], { isActive: false, membersFailed: false })).toEqual({
      kind: 'none',
      warn: false,
    })
  })

  // A failed member list used to read as "None yet", which might be false.
  it('says it is unknown when a member list could not be read', () => {
    expect(budgetsLine([], { isActive: true, membersFailed: true })).toEqual({ kind: 'unknown' })
  })

  it('still lists what was read when another list failed', () => {
    expect(budgetsLine(some, { isActive: true, membersFailed: true }).kind).toBe('some')
  })
})
