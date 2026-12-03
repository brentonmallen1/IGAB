import type { BudgetMember } from '../../../api/budgetMembers'
import type { Wish } from '../../../api/wishlist'
import { userLabel } from '../../../utils/userLabel'

/**
 * Whose a wish is, in words, and the wishlist narrowed to one person's.
 *
 * Presentation only: the owner is served (`owner_user_id`, null for the
 * household) and who may own one is the server's rule. The names are the
 * app's own label for a person (`userLabel`).
 */

export const HOUSEHOLD = 'household'
export const EVERYONE = 'everyone'
/** A member's user id, or one of the two above. */
export type OwnerFilter = string

/** Owners are worth showing only where more than one person uses the
 *  budget: on a budget of one, every wish is theirs. */
export function sharedBudget(members: BudgetMember[] | undefined): boolean {
  return (members?.length ?? 0) > 1
}

export function ownerLabel(ownerId: string | null, members: BudgetMember[]): string {
  if (ownerId === null) return 'Household'
  const member = members.find((m) => m.user_id === ownerId)
  // Someone who has left keeps their wishes until someone hands them on.
  return member ? userLabel(member) : 'A former member'
}

/** The choices for whose a wish is: each member, then the household. The
 *  household's value is the empty string, as a <select> needs a string. */
export function ownerChoices(members: BudgetMember[]): { value: string; label: string }[] {
  return [
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
    { value: '', label: 'Household' },
  ]
}

export function ownerFilters(members: BudgetMember[]): { value: OwnerFilter; label: string }[] {
  return [
    { value: EVERYONE, label: 'Everyone' },
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
    { value: HOUSEHOLD, label: 'Household' },
  ]
}

export function byOwner(wishes: Wish[], filter: OwnerFilter): Wish[] {
  if (filter === EVERYONE) return wishes
  const owner = filter === HOUSEHOLD ? null : filter
  return wishes.filter((w) => w.owner_user_id === owner)
}
