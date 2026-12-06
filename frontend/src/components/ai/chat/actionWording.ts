import type { ActionKindId, ChatAction } from '../../../api/aiChat'
import { hostOf } from '../../../utils/hostOf'

/**
 * What a proposed change says on its card.
 *
 * Pure. The server supplies the facts — the kind of change, the two names,
 * the amount, the month, what became of it — and this words them with the
 * person's own money and month formats. What may be proposed, and whether it
 * needs a confirmation, is decided on the server (`ai/actions.py`); nothing
 * here decides anything.
 */

interface Formats {
  money: (amount: number) => string
  month: (month: string) => string
}

export interface ActionWording {
  /** What would change, as one line. */
  title: string
  /** The detail under it: where from and to, or what it is now. */
  detail: string
  /** What became of it, once something has. Null while it waits. */
  outcome: string | null
  tone: 'pending' | 'done' | 'off' | 'failed'
}

const TITLES: Record<ActionKindId, (a: ChatAction, f: Formats) => string> = {
  move_money: (a, f) => `Move ${f.money(a.amount)}`,
  cover_overspending: (a, f) => `Cover ${a.to_name} with ${f.money(a.amount)}`,
  set_assigned: (a, f) => `Set ${a.to_name} to ${f.money(a.amount)}`,
  add_wish: (a) => `Add “${a.to_name}” to the wishlist`,
}

function detail(action: ChatAction, f: Formats): string {
  if (action.kind === 'add_wish') {
    const days = action.cooling_days
    const pause =
      days === null || days === undefined
        ? 'your usual cool-off'
        : days === 0
          ? 'no cool-off'
          : `${days}-day cool-off`
    // A wish with no price yet says so rather than showing $0.00 as a cost.
    const cost = action.amount > 0 ? f.money(action.amount) : 'no price yet'
    // Both absent on a proposal made before the chat could name them.
    const vendor = action.vendor ? `from ${action.vendor}` : null
    const tags = action.tags?.length ? `tagged ${action.tags.join(', ')}` : null
    const why = action.note ? `“${action.note}”` : null
    const link = action.url ? `with the link to ${hostOf(action.url)}` : null
    return [cost, vendor, tags, pause, why, link].filter(Boolean).join(' · ')
  }
  const when = f.month(action.month)
  if (action.kind === 'set_assigned') {
    const was = action.previous === null ? '' : `Assigned is ${f.money(action.previous)} now · `
    return `${was}${when}`
  }
  if (action.kind === 'cover_overspending') return `From ${action.from_name} · ${when}`
  return `${action.from_name} → ${action.to_name} · ${when}`
}

function outcome(action: ChatAction): Pick<ActionWording, 'outcome' | 'tone'> {
  switch (action.status) {
    case 'applied':
      // Said differently on purpose: one of these a person agreed to, and the
      // other happened because a setting said it could.
      return {
        outcome: action.auto ? 'Done without asking, as your settings allow' : 'Done',
        tone: 'done',
      }
    case 'cancelled':
      return { outcome: 'Cancelled. Nothing changed.', tone: 'off' }
    case 'failed':
      return {
        outcome: `Not done: ${action.error ?? 'the budget refused it'}`,
        tone: 'failed',
      }
    default:
      return { outcome: null, tone: 'pending' }
  }
}

export function actionWording(action: ChatAction, formats: Formats): ActionWording {
  const title =
    (TITLES as Record<string, (typeof TITLES)[ActionKindId] | undefined>)[action.kind]?.(
      action,
      formats
    ) ?? 'A change to your budget'
  return { title, detail: detail(action, formats), ...outcome(action) }
}

/** Whether the card still offers Confirm and Cancel. */
export function awaitsDecision(action: ChatAction): boolean {
  return action.status === 'pending'
}
