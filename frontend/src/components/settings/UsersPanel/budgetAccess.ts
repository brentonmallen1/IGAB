/**
 * Who can use which budget, as System → Users shows it.
 *
 * The server keeps membership per budget (`/{budget_id}/members`) and decides
 * who may change it (only a budget's owner). This module only turns those
 * served lists around so each person's row can say which budgets they are
 * on, and works out what a Save in "Budget access" has to send.
 */
import type { BudgetMember } from '../../../api/budgetMembers'
import type { Budget } from '../../../types'

export interface PersonBudget {
  id: string
  name: string
  role: BudgetMember['role']
}

/** The budgets `userId` is on, among those the signed-in person can see, in
 *  the order the budget list serves them. */
export function budgetsOf(
  userId: string,
  budgets: Budget[],
  membersByBudget: Record<string, BudgetMember[]>
): PersonBudget[] {
  return budgets.flatMap((b) => {
    const member = membersByBudget[b.id]?.find((m) => m.user_id === userId)
    return member ? [{ id: b.id, name: b.name, role: member.role }] : []
  })
}

/** Budgets the signed-in person can give others: only the ones they own. */
export function ownedBudgets(budgets: Budget[]): Budget[] {
  return budgets.filter((b) => b.role === 'owner')
}

/** What "Can use" starts with when adding someone: the budget you are in,
 *  when it is yours to give. */
export function defaultNewPersonBudgets(
  budgets: Budget[],
  currentBudgetId: string | null
): string[] {
  return ownedBudgets(budgets).some((b) => b.id === currentBudgetId) ? [currentBudgetId!] : []
}

export interface AccessRow {
  id: string
  name: string
  /** Owners can't lose a budget here; the box is shown ticked and locked. */
  isOwner: boolean
}

/** One row per budget you own, for the "Budget access" dialog. */
export function accessRows(
  userId: string,
  budgets: Budget[],
  membersByBudget: Record<string, BudgetMember[]>
): { rows: AccessRow[]; ticked: string[] } {
  const on = new Map(budgetsOf(userId, budgets, membersByBudget).map((b) => [b.id, b.role]))
  const rows = ownedBudgets(budgets).map((b) => ({
    id: b.id,
    name: b.name,
    isOwner: on.get(b.id) === 'owner',
  }))
  return { rows, ticked: rows.filter((r) => on.has(r.id)).map((r) => r.id) }
}

/** What a Save sends: budgets newly ticked are added, budgets unticked are
 *  removed. An owner's budget is never removed, whatever the boxes say. */
export function accessChanges(
  rows: AccessRow[],
  before: string[],
  after: string[]
): { add: string[]; remove: string[] } {
  const was = new Set(before)
  const now = new Set(after)
  const locked = new Set(rows.filter((r) => r.isOwner).map((r) => r.id))
  return {
    add: rows.filter((r) => now.has(r.id) && !was.has(r.id)).map((r) => r.id),
    remove: rows
      .filter((r) => was.has(r.id) && !now.has(r.id) && !locked.has(r.id))
      .map((r) => r.id),
  }
}

/** What to tell the admin when a save stopped part way. The dialog closes
 *  then, because what it started from is no longer true; reopening it reads
 *  the refetched lists. */
export function partialSaveMessage(
  rows: AccessRow[],
  done: string[],
  failed: string,
  reason: string
): string {
  const name = (id: string) => rows.find((r) => r.id === id)?.name ?? 'a budget'
  const saved = done.length > 0 ? `Changed ${done.map(name).join(', ')}. ` : ''
  return `${saved}${name(failed)} was not changed: ${reason}`
}

/** What a person's row says about their budgets. Unknown when a member list
 *  could not be read: "none" then might be false. A deactivated account with
 *  none is not warned about, since nobody will sign in to that list. */
export type BudgetsLine =
  { kind: 'unknown' } | { kind: 'none'; warn: boolean } | { kind: 'some'; budgets: PersonBudget[] }

export function budgetsLine(
  budgets: PersonBudget[],
  { isActive, membersFailed }: { isActive: boolean; membersFailed: boolean }
): BudgetsLine {
  if (budgets.length > 0) return { kind: 'some', budgets }
  if (membersFailed) return { kind: 'unknown' }
  return { kind: 'none', warn: isActive }
}
