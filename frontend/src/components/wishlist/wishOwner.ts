import type { BudgetMember } from '../../api/budgetMembers'
import { userLabel } from '../../utils/userLabel'

/**
 * Whose an item is, in words, and the choices for narrowing the list to one
 * person's.
 *
 * Presentation only: the owner is served (`owner_user_id`, null for the
 * household) and who may own one is the server's rule. A person's name is the
 * app's own label for them (`userLabel`). Ported from the old wishlist's
 * `wishOwner.ts`, which went with its UI.
 */

export const HOUSEHOLD = 'household'
export const EVERYONE = 'everyone'
/** A member's user id, or one of the two above. */
export type OwnerFilter = string

export function ownerLabel(ownerId: string | null, members: BudgetMember[]): string {
  if (ownerId === null) return 'Household'
  const member = members.find((m) => m.user_id === ownerId)
  // Someone who has left keeps their items until someone hands them on.
  return member ? userLabel(member) : 'A former member'
}

/** Everyone, each member, then the household. */
export function ownerFilters(members: BudgetMember[]): { value: OwnerFilter; label: string }[] {
  return [
    { value: EVERYONE, label: 'Everyone' },
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
    { value: HOUSEHOLD, label: 'Household' },
  ]
}

/** The filter as it can apply now: one remembered for someone no longer on
 *  the budget (or on another budget) is everyone, not an empty list. */
export function effectiveOwner(filter: OwnerFilter, members: BudgetMember[]): OwnerFilter {
  if (filter === EVERYONE || filter === HOUSEHOLD) return filter
  return members.some((m) => m.user_id === filter) ? filter : EVERYONE
}

export function isOwnedBy(ownerId: string | null, filter: OwnerFilter): boolean {
  if (filter === EVERYONE) return true
  return ownerId === (filter === HOUSEHOLD ? null : filter)
}
