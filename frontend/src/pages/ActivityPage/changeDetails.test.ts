import { describe, expect, it } from 'vitest'
import type { Change } from '../../api/changes'
import { formatMoneyWithOptions, PRIVACY_MASK } from '../../utils/money'
import { diffRows, fieldLabel, formatFieldValue, summarizeChange } from './changeDetails'

// The page passes `useFormatters().formatMoney`. This is its USD default.
const fmt = (n: number) => formatMoneyWithOptions(n, 'USD', 'comma_dot')

const PAYEE = '11111111-1111-1111-1111-111111111111'
const ACCOUNT = '22222222-2222-2222-2222-222222222222'
const CATEGORY = '33333333-3333-3333-3333-333333333333'
const TAG_A = '44444444-4444-4444-4444-444444444444'
const TAG_B = '55555555-5555-5555-5555-555555555555'
const WISH = '66666666-6666-6666-6666-666666666666'

const names = {
  [PAYEE]: 'Harborstone Market',
  [ACCOUNT]: 'Everyday Checking',
  [CATEGORY]: 'Groceries',
  [TAG_A]: 'Essential',
  [TAG_B]: 'Splurge',
  [WISH]: 'Standing desk',
}

function change(over: Partial<Change>): Change {
  return {
    id: 'c1',
    seq: 1,
    undo_seq: null,
    entity_type: 'transaction',
    entity_id: 'e1',
    action: 'create',
    before: null,
    after: null,
    batch_id: null,
    source: 'manual',
    undone_at: null,
    created_at: '2026-09-05T10:00:00+00:00',
    user_id: null,
    user_display_name: null,
    ...over,
  }
}

describe('summarizeChange', () => {
  it('says what a removed hand price was, its day, and which wish it was on', () => {
    expect(
      summarizeChange(
        change({
          entity_type: 'wish_price',
          action: 'delete',
          before: { wish_id: WISH, price: '349.0000', seen_on: '2026-11-09' },
        }),
        names,
        fmt
      )
    ).toBe('$349.00 on 2026-11-09 · Standing desk')
  })

  it('says which way the spread-yearly-bills setting was flipped', () => {
    const flip = (value: unknown) =>
      summarizeChange(
        change({
          entity_type: 'guide_state',
          action: 'update',
          before: { _key: 'reports:spread_sinking_funds', _value: null },
          after: { _key: 'reports:spread_sinking_funds', _value: value },
        }),
        names,
        fmt
      )
    expect(flip({ on: false })).toBe('Spread yearly bills over 12 months: off')
    // Turning it back on deletes the row: `_value` null is on.
    expect(flip(null)).toBe('Spread yearly bills over 12 months: on')
  })

  it('names a dismissed card-bill reminder and its date', () => {
    const dismissed = (key: string, value: unknown) =>
      summarizeChange(
        change({
          entity_type: 'guide_state',
          action: 'update',
          after: { _key: key, _value: value },
        }),
        names,
        fmt
      )
    const card = '7d3f6c1e-2b4a-4e8f-9a01-5c6d7e8f9a0b'
    expect(dismissed(`due:${card}:2026-10-03`, { dismissed_on: '2026-09-30' })).toBe(
      'Dismissed the reminder for a card bill due 2026-10-03'
    )
    expect(dismissed(`due:${card}:2026-10-03:past`, { dismissed_on: '2026-10-05' })).toBe(
      'Dismissed the reminder for a card bill past due since 2026-10-03'
    )
    expect(dismissed(`due:${card}:2026-07-03`, null)).toBe(
      'Cleared the dismissal for a card bill due 2026-07-03'
    )
  })

  it('leaves a guide setting it cannot name without a summary', () => {
    const row = change({
      entity_type: 'guide_state',
      action: 'update',
      after: { _key: 'prefs', _value: { checkup: false } },
    })
    expect(summarizeChange(row, names, fmt)).toBe('')
  })

  it('names the payee and account on a transaction, not their ids', () => {
    const summary = summarizeChange(
      change({ after: { amount: '-42.50', payee_id: PAYEE, account_id: ACCOUNT } }),
      names,
      fmt
    )
    expect(summary).toBe('−$42.50 · Harborstone Market · Everyday Checking')
  })

  it('keeps the context on a delete, read from the before side', () => {
    const summary = summarizeChange(
      change({
        action: 'delete',
        before: { amount: '-42.50', payee_id: PAYEE, account_id: ACCOUNT },
      }),
      names,
      fmt
    )
    expect(summary).toBe('−$42.50 · Harborstone Market · Everyday Checking')
  })

  it('truncates a long payee instead of flooding the line', () => {
    const longNames = { [PAYEE]: 'The Extremely Long Payee Name Emporium & Co' }
    const summary = summarizeChange(
      change({ after: { amount: '-5.00', payee_id: PAYEE } }),
      longNames,
      fmt
    )
    // utils/truncateLabel's rule: `max - 2` characters and the ellipsis. This
    // page's own copy kept one more ("…Long Paye…") than every chart did.
    expect(summary).toBe('−$5.00 · The Extremely Long Pay…')
  })

  it('leaves the line bare when the names map has no answer', () => {
    const summary = summarizeChange(
      change({ after: { amount: '-5.00', payee_id: PAYEE, account_id: ACCOUNT } }),
      {},
      fmt
    )
    expect(summary).toBe('−$5.00')
  })

  it('names the category on an assignment', () => {
    const summary = summarizeChange(
      change({
        entity_type: 'assignment',
        action: 'update',
        before: { assigned: '0', category_id: CATEGORY },
        after: { assigned: '120', category_id: CATEGORY },
      }),
      names,
      fmt
    )
    expect(summary).toBe('Assigned → $120.00 · Groceries')
  })

  it('names tags in a membership move', () => {
    const summary = summarizeChange(
      change({
        entity_type: 'category_tags',
        action: 'update',
        before: { _tag_ids: [TAG_A] },
        after: { _tag_ids: [TAG_B] },
      }),
      names,
      fmt
    )
    expect(summary).toBe('Tags → Splurge')
  })
})

describe('diffRows', () => {
  it('shows only the fields an update moved, before → after', () => {
    const rows = diffRows(
      change({
        action: 'update',
        before: { amount: '-42.50', memo: 'weekly shop', payee_id: PAYEE },
        after: { amount: '-60.00', memo: 'weekly shop', payee_id: PAYEE },
      }),
      names,
      fmt
    )
    expect(rows).toEqual([{ label: 'amount', before: '−$42.50', after: '−$60.00' }])
  })

  it('resolves reference moves to names on both sides', () => {
    const other = { ...names, [TAG_A]: 'Essential' }
    const rows = diffRows(
      change({
        entity_type: 'category_tags',
        action: 'update',
        before: { _tag_ids: [TAG_A] },
        after: { _tag_ids: [TAG_A, TAG_B] },
      }),
      other,
      fmt
    )
    expect(rows).toEqual([{ label: 'tags', before: 'Essential', after: 'Essential, Splurge' }])
  })

  it('shows a create on the after side only, skipping empty fields', () => {
    const rows = diffRows(
      change({ after: { amount: '-42.50', memo: null, account_id: ACCOUNT } }),
      names,
      fmt
    )
    expect(rows).toEqual([
      { label: 'amount', before: null, after: '−$42.50' },
      { label: 'account', before: null, after: 'Everyday Checking' },
    ])
  })

  it('shows a delete on the before side only', () => {
    const rows = diffRows(
      change({ action: 'delete', before: { name: 'Kayak', price: '450' } }),
      names,
      fmt
    )
    expect(rows).toEqual([
      { label: 'name', before: 'Kayak', after: null },
      { label: 'price', before: '$450.00', after: null },
    ])
  })

  it('returns nothing for reorders and archives — their payloads are bookkeeping', () => {
    expect(diffRows(change({ action: 'reorder', before: { _order: ['a'] } }), names, fmt)).toEqual(
      []
    )
    expect(
      diffRows(change({ action: 'archive', after: { x: { is_archived: true } } }), names, fmt)
    ).toEqual([])
  })
})

// This module used to print money itself: a hard-coded "$", `toFixed(2)`, and
// "+$0.00" for a zero amount. The feed now goes through the page's formatter.
describe('money in the feed', () => {
  const masked = () => PRIVACY_MASK
  const euro = (n: number) => formatMoneyWithOptions(n, 'EUR', 'comma_dot')

  it('keeps privacy mode on — the feed printed real amounts through the mask', () => {
    const txn = change({ action: 'update', before: { amount: '-42.50' }, after: { amount: '-60' } })
    expect(summarizeChange(txn, names, masked)).toBe(`Amount → −${PRIVACY_MASK}`)
    expect(diffRows(txn, names, masked)).toEqual([
      { label: 'amount', before: `−${PRIVACY_MASK}`, after: `−${PRIVACY_MASK}` },
    ])
    const assigned = change({ entity_type: 'assignment', after: { assigned: '120' } })
    expect(summarizeChange(assigned, names, masked)).toBe(`Assigned ${PRIVACY_MASK}`)
  })

  it("prints the budget's currency, not a hard-coded dollar sign", () => {
    const price = change({
      entity_type: 'wish_price',
      after: { price: '349', seen_on: '2026-11-09' },
    })
    expect(summarizeChange(price, {}, euro)).toBe('€349.00 on 2026-11-09')
  })

  it('spells an amount one way on the summary and in the rows beneath it', () => {
    // The summary read "Amount → −$60.00" over rows reading "-$42.50" and
    // "-$60.00": two minus signs on one card.
    const txn = change({
      action: 'update',
      before: { amount: '-42.50', entered_amount: '-42.50', bank_amount: '15' },
      after: { amount: '-60.00', entered_amount: '-60.00', bank_amount: '15.5' },
    })
    expect(summarizeChange(txn, {}, fmt)).toBe('Changed 3 fields')
    expect(diffRows(txn, {}, fmt)).toEqual([
      { label: 'amount', before: '−$42.50', after: '−$60.00' },
      { label: 'entered amount', before: '−$42.50', after: '−$60.00' },
      { label: 'bank amount', before: '+$15.00', after: '+$15.50' },
    ])
    const one = change({ action: 'update', before: { amount: '-42.50' }, after: { amount: '-60' } })
    expect(summarizeChange(one, {}, fmt)).toBe(`Amount → ${diffRows(one, {}, fmt)[0].after}`)
  })

  it('leaves a balance unsigned: its sign is not a direction', () => {
    const snap = change({ entity_type: 'liability_snapshot', after: { balance: '1200' } })
    expect(diffRows(snap, {}, fmt)).toEqual([
      { label: 'balance', before: null, after: '$1,200.00' },
    ])
  })

  it('gives a zero amount no sign — it read "+$0.00"', () => {
    expect(summarizeChange(change({ after: { amount: '0' } }), {}, fmt)).toBe('$0.00')
  })
})

describe('formatFieldValue', () => {
  it('stubs an id the names map does not know instead of printing a UUID', () => {
    expect(formatFieldValue('payee_id', PAYEE, {}, fmt)).toBe('#1111')
  })
  it('renders booleans, blanks and documents readably', () => {
    expect(formatFieldValue('is_closed', true, {}, fmt)).toBe('yes')
    expect(formatFieldValue('memo', null, {}, fmt)).toBe('—')
    expect(formatFieldValue('payload', { a: 1 }, {}, fmt)).toBe('(document)')
    expect(formatFieldValue('interest_rate', '6.5', {}, fmt)).toBe('6.5%')
  })
})

describe('labels and truncation', () => {
  it('speaks field names like a person', () => {
    expect(fieldLabel('category_id')).toBe('category')
    expect(fieldLabel('_tag_ids')).toBe('tags')
    expect(fieldLabel('next_occurrence_date')).toBe('next occurrence date')
  })
})
