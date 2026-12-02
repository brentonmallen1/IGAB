import { describe, expect, it } from 'vitest'
import type { PayeeWithCount } from '../../api/payees'
import { deleteWarning, isUnusedPayee, selectionAfterDelete, sortPayees } from './payeeUsage'

function payee(name: string, over: Partial<PayeeWithCount> = {}): PayeeWithCount {
  return {
    id: name,
    name,
    transaction_count: 0,
    scheduled_count: 0,
    last_used: null,
    mapping_samples: [],
    match_pattern: null,
    ...over,
  } as PayeeWithCount
}

describe('isUnusedPayee', () => {
  it('is true when nothing at all refers to it', () => {
    expect(isUnusedPayee(payee('Harborstone Fuel 4821'))).toBe(true)
  })

  it('is false with a transaction', () => {
    expect(isUnusedPayee(payee('Corner Grocer', { transaction_count: 1 }))).toBe(false)
  })

  it('is false for the payee a schedule has yet to post under', () => {
    expect(isUnusedPayee(payee('Lakeside Property', { scheduled_count: 1 }))).toBe(false)
  })

  it('is false while it still routes imports, by pattern or by sample', () => {
    expect(
      isUnusedPayee(payee('Northwind Payserv', { match_pattern: '^NORTHWIND PAYSERV ' }))
    ).toBe(false)
    expect(
      isUnusedPayee(payee('Northwind Payserv', { mapping_samples: ['NORTHWIND PAYSERV 2608'] }))
    ).toBe(false)
  })
})

describe('sortPayees', () => {
  const rows = [
    payee('Cedar Hardware', { transaction_count: 2, last_used: '2026-08-19' }),
    payee('Corner Grocer', { transaction_count: 48, last_used: '2026-11-28' }),
    payee('Sq Blue Bottle'),
    payee('Harborstone Fuel'),
  ]
  const names = (key: Parameters<typeof sortPayees>[1], desc: boolean) =>
    sortPayees(rows, key, desc).map((p) => p.name)

  it('sorts by name both ways', () => {
    expect(names('name', false)[0]).toBe('Cedar Hardware')
    expect(names('name', true)[0]).toBe('Sq Blue Bottle')
  })

  it('puts the zeroes first by count, in name order among themselves', () => {
    expect(names('transactions', false)).toEqual([
      'Harborstone Fuel',
      'Sq Blue Bottle',
      'Cedar Hardware',
      'Corner Grocer',
    ])
  })

  it('keeps ties in name order when descending too', () => {
    expect(names('transactions', true)).toEqual([
      'Corner Grocer',
      'Cedar Hardware',
      'Harborstone Fuel',
      'Sq Blue Bottle',
    ])
  })

  it('treats never-used as older than any date', () => {
    expect(names('lastUsed', false).slice(0, 2)).toEqual(['Harborstone Fuel', 'Sq Blue Bottle'])
    expect(names('lastUsed', true)[0]).toBe('Corner Grocer')
  })

  it('does not reorder the list it was given', () => {
    const before = rows.map((p) => p.name)
    sortPayees(rows, 'transactions', true)
    expect(rows.map((p) => p.name)).toEqual(before)
  })
})

describe('deleteWarning', () => {
  it('says nothing is lost when nothing uses them', () => {
    expect(deleteWarning([payee('A'), payee('B')])).toBe('Nothing uses them.')
  })

  it('says "it" of a single payee', () => {
    // The page used to patch this in by string replace.
    expect(deleteWarning([payee('A')])).toBe('Nothing uses it.')
  })

  it('counts the transactions that lose their payee', () => {
    expect(deleteWarning([payee('A', { transaction_count: 1 })])).toBe(
      '1 transaction will have no payee.'
    )
    expect(
      deleteWarning([payee('A', { transaction_count: 2 }), payee('B', { transaction_count: 3 })])
    ).toBe('5 transactions will have no payee.')
  })

  it('counts schedules too', () => {
    expect(deleteWarning([payee('A', { transaction_count: 2, scheduled_count: 1 })])).toBe(
      '2 transactions and 1 scheduled transaction will have no payee.'
    )
  })
})

describe('selectionAfterDelete', () => {
  it('drops exactly what was deleted', () => {
    expect(selectionAfterDelete(new Set(['a', 'b', 'c']), ['b'])).toEqual(['a', 'c'])
  })

  it('leaves the selection alone when a row outside it was deleted', () => {
    expect(selectionAfterDelete(new Set(['a', 'b']), ['z'])).toEqual(['a', 'b'])
  })

  it('keeps a payee the server refused to delete', () => {
    // Asked for a, b and a transfer payee; only a and b went.
    expect(selectionAfterDelete(new Set(['a', 'b', 'transfer']), ['a', 'b'])).toEqual(['transfer'])
  })

  it('is empty once everything selected is gone', () => {
    expect(selectionAfterDelete(new Set(['a']), ['a'])).toEqual([])
  })
})
