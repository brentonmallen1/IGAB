/**
 * Summaries and diffs for change-log rows — pure, so every branch tests
 * without mounting the page.
 *
 * A snapshot stores bare ids; the server sends a `names` map beside each
 * page (id → display name, deleted entities included) and everything here
 * resolves through it. The map is the single authority on what resolves:
 * any string value it knows becomes a name, so this module never keeps its
 * own list of which fields are references.
 */
import type { Change } from '../../api/changes'
import { guideStateSummary } from './changeLabels'
import { parseApiDecimal, signedMoney } from '../../utils/money'
import { truncateLabel } from '../../utils/truncateLabel'

export type Names = Record<string, string>

/** The page's `formatMoney`: the budget's currency and number format, and
 *  the privacy mask. */
export type Money = (amount: number) => string

/** One row of the expanded diff panel. `before`/`after` are display-ready;
 *  null means "no value on that side" (a create has no befores). */
export interface DiffRow {
  label: string
  before: string | null
  after: string | null
}

const MONEY_FIELDS = new Set([
  'amount',
  'entered_amount',
  'bank_amount',
  'assigned',
  'target_amount',
  'target_limit',
  'balance',
  'value',
  'manual_balance',
  'manual_value',
  'statement_balance',
  'cleared_balance',
  'adjustment_amount',
  // A wish's price before the wishlist's rebuild, on rows the log keeps.
  'cost',
  'minimum_payment',
  'minimum_payment_floor',
  'planned_extra_payment',
  'original_principal',
  'price',
])

/** A snapshot's stored decimal, through the page's formatter. This module
 *  wrote its own "$" and `toFixed(2)`, so the feed ignored the currency
 *  setting and printed real amounts through privacy mode. */
function figure(value: unknown, money: Money): string {
  return money(parseApiDecimal(String(value)))
}

/** The money fields whose sign is their meaning — a transaction's amount and
 *  the bank's view of it, out or in. Signed wherever they show, the summary
 *  line and the diff rows beneath it alike: the rows read "-$42.50" under an
 *  "Amount → −$60.00", two minus signs on one card. A balance or a goal is
 *  not a direction, so it stays plain. */
const SIGNED_FIELDS = new Set(['amount', 'entered_amount', 'bank_amount'])

/** The same, its sign spelled out — `utils/money.signedMoney`'s rule, so a
 *  zero amount reads "$0.00", not "+$0.00". */
function signedFigure(value: unknown, money: Money): string {
  return signedMoney(parseApiDecimal(String(value)), money)
}

/** Room for a payee, account or category name beside a change's amount. */
const CONTEXT_NAME_MAX = 24
/** An id the names map does not know, shortened to a stub. */
const ID_STUB_MAX = 9

/** Display form of one snapshot value. Ids the names map knows become
 *  names; unknown ids shorten to a stub rather than a full UUID. */
export function formatFieldValue(
  field: string,
  value: unknown,
  names: Names,
  money: Money
): string {
  if (value === null || value === undefined || value === '') return '—'
  if (Array.isArray(value)) {
    if (value.length === 0) return '—'
    return value.map((v) => names[String(v)] ?? truncateLabel(String(v), ID_STUB_MAX)).join(', ')
  }
  if (typeof value === 'object') return '(document)'
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  const text = String(value)
  const named = names[text]
  if (named) return named
  if (SIGNED_FIELDS.has(field)) return signedFigure(text, money)
  if (MONEY_FIELDS.has(field)) return figure(text, money)
  if (field === 'interest_rate' || field === 'minimum_payment_percent') return `${text}%`
  if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(text)) return `#${text.slice(0, 4)}`
  return text
}

/** "category_id" → "category", "_tag_ids" → "tags"…
 *  mostly mechanical; the few special cases are spellings a person expects. */
export function fieldLabel(field: string): string {
  if (field === '_tag_ids') return 'tags'
  if (field === 'memo') return 'memo'
  return field
    .replace(/^_/, '')
    .replace(/_ids?$/, '')
    .replaceAll('_', ' ')
}

/** Which reference fields say what a row was ABOUT, per entity — the
 *  " · Payee · Account" (or " · Category") tail on the summary line. */
const CONTEXT_FIELDS: Record<string, string[]> = {
  transaction: ['payee_id', 'account_id'],
  scheduled_transaction: ['payee_id', 'account_id'],
  assignment: ['category_id'],
  category_target: ['category_id'],
  liability_snapshot: ['liability_id'],
  asset_value: ['asset_id'],
  property_profile: ['asset_id'],
  wish_price: ['wish_id'],
}

/** Read from after falling back to before, so deletes keep their context. */
function contextSuffix(change: Change, names: Names): string {
  const fields = CONTEXT_FIELDS[change.entity_type]
  if (!fields) return ''
  const snap = { ...(change.before ?? {}), ...(change.after ?? {}) }
  const parts = fields
    .map((field) => names[String(snap[field] ?? '')])
    .filter((name): name is string => Boolean(name))
    .map((name) => truncateLabel(name, CONTEXT_NAME_MAX))
  return parts.length ? ` · ${parts.join(' · ')}` : ''
}

type Snap = Record<string, unknown>

function datedFigure(value: unknown, day: unknown, money: Money): string {
  // Dated balance/value points and hand prices: the figure and its day.
  return value ? `${figure(value, money)} on ${day as string}` : ''
}

/** Per-entity figure lines; anything not listed (or listed but empty) falls
 *  through to the name/label fallback in `summarizeSnapshot`. */
const FIGURE_SUMMARY: Record<string, (snap: Snap, money: Money) => string> = {
  transaction: (s, m) => (s.amount != null ? signedFigure(s.amount, m) : ''),
  scheduled_transaction: (s, m) => (s.amount != null ? signedFigure(s.amount, m) : ''),
  assignment: (s, m) => (s.assigned ? `Assigned ${figure(s.assigned, m)}` : ''),
  category_target: (s, m) => (s.target_amount ? `Goal ${figure(s.target_amount, m)}` : ''),
  liability_snapshot: (s, m) => datedFigure(s.balance, s.date, m),
  asset_value: (s, m) => datedFigure(s.value, s.date, m),
  property_profile: (s) =>
    s.address ? `${s.address as string}${s.enabled === false ? ' · not tracked' : ''}` : '',
  property_settings: (s) => (s.cadence ? `Checked ${s.cadence as string}` : ''),
  wish_price: (s, m) => datedFigure(s.price, s.seen_on, m),
  reconciliation: (s, m) =>
    s.statement_balance ? `Statement ${figure(s.statement_balance, m)}` : '',
  card_ending: (s) => (s.last4 ? `Card ending ${s.last4 as string}` : ''),
}

/** One summarizer for both sides — a create reads `after`, a delete reads
 *  `before`, and the text for a given entity must be the same either way. */
function summarizeSnapshot(change: Change, snap: Snap | null, money: Money): string {
  if (!snap) return ''
  const line = FIGURE_SUMMARY[change.entity_type]?.(snap, money)
  if (line) return line
  // Everything else that carries a name (or an account type's label) is
  // summarized by it.
  return ((snap.name ?? snap.label) as string) ?? ''
}

function changedFields(change: Change): string[] {
  const before = change.before ?? {}
  const after = change.after ?? {}
  return Object.keys({ ...before, ...after }).filter((key) => {
    if (key.startsWith('_') && key !== '_tag_ids') return false
    return String(before[key]) !== String(after[key])
  })
}

function summarizeUpdate(change: Change, names: Names, money: Money): string {
  if (change.entity_type === 'guide_state') return guideStateSummary(change.after) ?? ''
  const after = change.after ?? {}
  const changed = changedFields(change)
  if (changed.length === 0) return ''
  if (changed.length === 1) {
    const field = changed[0]
    if (field === 'approved') return 'Marked approved'
    if (field === 'cleared') return `Cleared: ${after.cleared}`
    if (field === 'amount') return `Amount → ${signedFigure(after.amount, money)}`
    if (field === 'name') return `Renamed to "${after.name}"`
    if (field === 'assigned') return `Assigned → ${figure(after.assigned, money)}`
    if (field === '_tag_ids')
      return `Tags → ${formatFieldValue('_tag_ids', after._tag_ids, names, money)}`
    return `Changed ${fieldLabel(field)}`
  }
  return `Changed ${changed.length} fields`
}

/** The card's one-line summary: the figure or name, then who/where context
 *  (payee · account, or the category) resolved through the names map. */
export function summarizeChange(change: Change, names: Names, money: Money): string {
  let core = ''
  if (change.action === 'create' || change.action === 'import') {
    core = summarizeSnapshot(change, change.after, money)
  } else if (change.action === 'delete') {
    core = summarizeSnapshot(change, change.before, money)
  } else if (change.action === 'update' || change.action === 'approve') {
    core = summarizeUpdate(change, names, money)
  } else if (change.action === 'merge') {
    core = 'Merged into another'
  }
  // Archive rows carry id-keyed payloads (one archive touches many rows), so
  // the field-diff summarizer would print raw ids; the action label says it.
  if (change.action === 'archive' || change.action === 'unarchive') return ''
  if (!core) return ''
  return `${core}${contextSuffix(change, names)}`
}

/**
 * The expanded panel's rows: what it was before, what it is after.
 *
 * Updates show only the fields that moved; creates and deletes show the
 * whole snapshot on their one side. Reorders and archives return nothing —
 * their payloads are id-keyed bookkeeping, and the action label already
 * says everything a person could read from them.
 */
export function diffRows(change: Change, names: Names, money: Money): DiffRow[] {
  if (change.action === 'reorder' || change.action === 'archive' || change.action === 'unarchive') {
    return []
  }
  const before = change.before ?? {}
  const after = change.after ?? {}

  if (change.action === 'update' || change.action === 'approve' || change.action === 'merge') {
    return changedFields(change).map((field) => ({
      label: fieldLabel(field),
      before: formatFieldValue(field, before[field], names, money),
      after: formatFieldValue(field, after[field], names, money),
    }))
  }

  // create/import read after; delete reads before — one side only.
  const side = change.action === 'delete' ? before : after
  const isDelete = change.action === 'delete'
  return Object.keys(side)
    .filter((key) => !key.startsWith('_') || key === '_tag_ids')
    .filter((key) => side[key] !== null && side[key] !== undefined && side[key] !== '')
    .map((field) => ({
      label: fieldLabel(field),
      before: isDelete ? formatFieldValue(field, side[field], names, money) : null,
      after: isDelete ? null : formatFieldValue(field, side[field], names, money),
    }))
}
