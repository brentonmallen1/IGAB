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
/** How the everyone filter reads: beside Household, "Everyone" read as the
 *  same thing in a household budget. */
export const ALL_ITEMS = 'All items'
/** A member's user id, or one of the two above. */
export type OwnerFilter = string

/** Someone who has left keeps their items until someone hands them on. */
const FORMER_MEMBER = 'A former member'

export function ownerLabel(ownerId: string | null, members: BudgetMember[]): string {
  if (ownerId === null) return 'Household'
  const member = members.find((m) => m.user_id === ownerId)
  return member ? userLabel(member) : FORMER_MEMBER
}

/**
 * Whose an item can be made: the household (`HOUSEHOLD`) first — a new item
 * is the household's unless it is one person's own — then each member, then,
 * when the item is a former member's, that person, so the choice shows who it
 * is now. The add form's and the item's Whose both.
 */
export function ownerOptions(
  members: BudgetMember[],
  current: string | null
): { value: string; label: string }[] {
  return [
    { value: HOUSEHOLD, label: 'Household' },
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
    ...(current !== null && !members.some((m) => m.user_id === current)
      ? [{ value: current, label: FORMER_MEMBER }]
      : []),
  ]
}

/**
 * All items, the household's, then each member's. The first reads "All
 * items", not "Everyone": beside Household, "Everyone" read as the same
 * thing in a household budget.
 */
export function ownerFilters(members: BudgetMember[]): { value: OwnerFilter; label: string }[] {
  return [
    { value: EVERYONE, label: ALL_ITEMS },
    { value: HOUSEHOLD, label: 'Household' },
    ...members.map((m) => ({ value: m.user_id, label: userLabel(m) })),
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
