import type {
  CheckCadence,
  MarkKind,
  Wish,
  WishCreate,
  WishUpdate,
  WishlistLimits,
} from '../../api/wishlist'
import { parseAmountExpressionInput, toAmountInput } from '../../utils/amountExpression'
import { parseLocalDate, toISODate } from '../../utils/dates'
import { parseAmountInput } from '../../utils/money'
import { days } from './wishCopy'

/**
 * The add and edit form, as data: what it holds while typed, how a served
 * item fills it, and what a save sends. Pure, so every rule here is a
 * one-line test; `ItemForm.tsx` is only the wiring.
 */

export interface WishDraft {
  url: string
  name: string
  vendor: string
  /** As typed: an amount box is the whole equation (`parseAmountExpressionInput`). */
  price: string
  /** How many are wanted; `price` is of one. */
  quantity: number
  waitReason: string
  notes: string
  /** A member's user id; null is the household's. */
  owner: string | null
  tagIds: string[]
  categoryId: string | null
  coolingDays: number
  priority: boolean
  cadence: CheckCadence
  markKind: MarkKind
  /** As typed: a percentage for a drop, an amount for "at or under". */
  markValue: string
  /** A picture Fill from link found, fetched and kept by the server on save. */
  pictureUrl: string | null
}

/** A new item's form: the household's (`owner` null) until someone makes it
 *  one person's own. */
export function newDraft(coolingDays: number): WishDraft {
  return {
    url: '',
    name: '',
    vendor: '',
    price: '',
    quantity: 1,
    waitReason: '',
    notes: '',
    owner: null,
    tagIds: [],
    categoryId: null,
    coolingDays,
    priority: false,
    cadence: 'off',
    markKind: 'none',
    markValue: '',
    pictureUrl: null,
  }
}

/** A drop's percentage as it reads in its box: "10", "12.5". */
function percentInput(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** The mark's value as its box shows it, by kind. */
export function markInput(kind: MarkKind, value: number | null): string {
  if (value === null || kind === 'none') return ''
  return kind === 'drop_pct' ? percentInput(value) : toAmountInput(value)
}

export function draftOf(wish: Wish): WishDraft {
  return {
    url: wish.url ?? '',
    name: wish.name,
    vendor: wish.vendor ?? '',
    price: toAmountInput(wish.price),
    quantity: wish.quantity,
    waitReason: wish.wait_reason ?? '',
    notes: wish.notes ?? '',
    owner: wish.owner_user_id,
    tagIds: wish.tag_ids,
    categoryId: wish.envelope?.category_id ?? null,
    coolingDays: wish.cooling_days ?? 0,
    priority: wish.is_priority,
    cadence: wish.check_cadence,
    markKind: wish.mark_kind,
    markValue: markInput(wish.mark_kind, wish.mark_value),
    pictureUrl: null,
  }
}

export type DraftField = 'name' | 'price' | 'markValue' | 'url'
export type DraftErrors = Partial<Record<DraftField, string>>

/**
 * The mark as the server takes it, or the words to show beside its box.
 *
 * Only the value is checked here. That a mark needs an envelope — it is "the
 * price reaches this AND the envelope holds enough" — is the server's rule:
 * an item left with no envelope has its mark cleared in the same save, so
 * the client sends what is there and never rewrites it to none.
 */
export function checkMark(
  kind: MarkKind,
  typed: string
): { kind: MarkKind; value: number | null } | { error: string } {
  if (kind === 'none') return { kind: 'none', value: null }
  if (kind === 'drop_pct') {
    const pct = parseAmountInput(typed)
    // The server's range: more than 0 and less than 100 percent.
    if (Number.isNaN(pct) || pct <= 0 || pct >= 100) {
      return { error: 'A drop of more than 0 and less than 100 percent, like 10' }
    }
    return { kind, value: pct }
  }
  const amount = parseAmountExpressionInput(typed)
  if (Number.isNaN(amount) || amount <= 0) return { error: 'Enter a price, like 99.00' }
  return { kind, value: amount }
}

/**
 * The mark a save sends, or the error to show at its box. Without an
 * envelope the mark's box is not shown, so a value that does not read is
 * not an error nobody can reach: the mark is left out of the save and the
 * server, which clears an envelope-less item's mark, has the last word.
 */
function draftMark(
  draft: WishDraft
): { mark: Pick<WishUpdate, 'mark_kind' | 'mark_value'> } | { error: string } {
  const mark = checkMark(draft.markKind, draft.markValue)
  if ('error' in mark) return draft.categoryId === null ? { mark: {} } : mark
  return { mark: { mark_kind: mark.kind, mark_value: mark.value } }
}

type Body = Omit<WishCreate, 'client_today'>

/** What the typed fields say is wrong, before anything is sent. */
function draftErrors(
  draft: WishDraft,
  limits: WishlistLimits,
  mark: ReturnType<typeof draftMark>
): DraftErrors {
  const errors: DraftErrors = {}
  const name = draft.name.trim()
  if (!name) errors.name = 'Name the item'
  else if (name.length > limits.max_name) errors.name = `At most ${limits.max_name} characters`
  if (Number.isNaN(parseAmountExpressionInput(draft.price))) {
    errors.price = 'Enter the price, like 119.00'
  }
  const url = draft.url.trim()
  if (url && !/^https?:\/\//i.test(url)) errors.url = 'A link starts with http:// or https://'
  if ('error' in mark) errors.markValue = mark.error
  return errors
}

/** The cool-off and the priority, each only when an edit changes it — so an
 *  edit never restarts a wait, or takes a priority, by accident. */
function changedTiming(
  draft: WishDraft,
  editing: Wish | null
): Pick<WishUpdate, 'cooling_days' | 'is_priority'> {
  const out: Pick<WishUpdate, 'cooling_days' | 'is_priority'> = {}
  if (!editing || (editing.cooling_days ?? 0) !== draft.coolingDays) {
    out.cooling_days = draft.coolingDays
  }
  if (!editing ? draft.priority : editing.is_priority !== draft.priority) {
    out.is_priority = draft.priority
  }
  return out
}

/**
 * What a save sends, or what to fix first. `editing` is the item being
 * edited: its cool-off and priority are sent only when they change.
 */
export function draftBody(
  draft: WishDraft,
  limits: WishlistLimits,
  editing: Wish | null = null
): { body: Body & WishUpdate; errors: null } | { body: null; errors: DraftErrors } {
  const mark = draftMark(draft)
  const errors = draftErrors(draft, limits, mark)
  if (Object.keys(errors).length > 0 || 'error' in mark) return { body: null, errors }
  const url = draft.url.trim()
  const body: Body & WishUpdate = {
    name: draft.name.trim(),
    vendor: draft.vendor.trim() || null,
    url: url || null,
    price: parseAmountExpressionInput(draft.price),
    quantity: draft.quantity,
    notes: draft.notes.trim() ? draft.notes : null,
    wait_reason: draft.waitReason.trim() || null,
    owner_user_id: draft.owner,
    tag_ids: draft.tagIds,
    category_id: draft.categoryId,
    check_cadence: draft.cadence,
    ...mark.mark,
    ...changedTiming(draft, editing),
  }
  if (draft.pictureUrl) body.picture_url = draft.pictureUrl
  return { body, errors: null }
}

/**
 * When a cool-off `length` days long, counted from `added`, ends — the
 * form's preview of `cooling_until_for` on the server. Two copies of one
 * rule by necessity (the form shows it before anything is saved), so both
 * run `shared/cooling_cases.json`.
 */
export function coolingEnds(added: string, length: number): string {
  const day = parseLocalDate(added)
  day.setDate(day.getDate() + Math.max(0, length))
  return toISODate(day)
}

/** The cool-off lengths offered: 14, 30, 60 and 90 days, plus the budget's
 *  own default and the item's current length when either is another. */
export function coolOffChoices(defaultDays: number, current: number): number[] {
  return [...new Set([14, 30, 60, 90, defaultDays, current])].sort((a, b) => a - b)
}

/**
 * The household's default cool-off as typed in Settings: whole days, 0 to
 * the served `max_cooling_days`. Text that is not one is an error to show,
 * never a silent 0 — 0 means "no wait", which is a choice, not a fallback.
 */
export function parseCoolOffDays(
  text: string,
  max: number
): { days: number; error: null } | { days: null; error: string } {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) {
    return { days: null, error: `Whole days, 0 to ${max}.` }
  }
  const n = Number(trimmed)
  if (n > max) return { days: null, error: `At most ${max} days.` }
  return { days: n, error: null }
}

export function coolOffLabel(length: number): string {
  return length === 0 ? 'None' : days(length)
}

/** Under the cool-off: "30 days is your default. Ends Jan 4." */
export function coolOffHelp(length: number, defaultDays: number, endsOn: string): string {
  const when = length === 0 ? 'No wait' : `Ends ${endsOn}`
  return length === defaultDays ? `${when} · your default` : when
}

/** "Jane's", "the household's": whose priority it would be. */
export function possessive(ownerName: string | null): string {
  return ownerName === null ? 'the household’s' : `${ownerName}’s`
}

/** "Jane's priority", "The household's priority": the priority flag's name. */
export function priorityLabel(ownerName: string | null): string {
  const whose = possessive(ownerName)
  return `${whose.charAt(0).toUpperCase()}${whose.slice(1)} priority`
}

/**
 * The item a priority for `owner` would take over from: the wanted item that
 * is that owner's priority now (served `is_priority`), never `self`.
 */
export function priorityHolder(
  items: Wish[],
  owner: string | null,
  self: string | null = null
): Wish | null {
  return (
    items.find(
      (w) => w.status === 'wanted' && w.is_priority && w.owner_user_id === owner && w.id !== self
    ) ?? null
  )
}

/** Under the priority switch, before it is set: the priority it would
 *  replace, if that owner has one. */
export function priorityHelp(holder: Wish | null): string | undefined {
  return holder ? `Replaces ${holder.name}` : undefined
}

/** Under the priority toggle, after it took over from another. */
export function tookOverText(replaced: Pick<Wish, 'name'>): string {
  return `Replaced ${replaced.name}`
}
