import { describe, expect, it } from 'vitest'
import type { Transaction, TransactionMatch } from '../../../types'
import { buildRowItems, indexMatches } from './matchPairs'

const txn = (id: string) => ({ id }) as Transaction

function match(id: string, synced: string, manual: string, created = '2026-12-01T19:59:00Z') {
  return {
    id,
    synced_transaction_id: synced,
    manual_transaction_id: manual,
    confidence_score: 0.7,
    status: 'pending',
    created_at: created,
  } as TransactionMatch
}

const shape = (items: ReturnType<typeof buildRowItems>) =>
  items.map((it) =>
    it.kind === 'duplicate'
      ? `pair(${it.txn.id}+${it.partner.id})`
      : it.match
        ? `marked(${it.txn.id}:${it.match.id})`
        : it.txn.id
  )

describe('buildRowItems', () => {
  it('draws rows with no open pair as they are, in order', () => {
    expect(shape(buildRowItems([txn('a'), txn('b')], indexMatches([])))).toEqual(['a', 'b'])
  })

  it('draws a pair in one section under one bar', () => {
    const index = indexMatches([match('m1', 'bank', 'typed')])
    expect(shape(buildRowItems([txn('x'), txn('typed'), txn('bank')], index))).toEqual([
      'x',
      'pair(typed+bank)',
    ])
  })

  it('marks both rows of a pair split across sections', () => {
    // The register's own case: the typed row is in the main list and the
    // bank's copy waits in Pending. Each list is built separately, and each
    // used to draw its row bare.
    const index = indexMatches([match('m1', 'bank', 'typed')])
    expect(shape(buildRowItems([txn('typed'), txn('x')], index))).toEqual(['marked(typed:m1)', 'x'])
    expect(shape(buildRowItems([txn('bank')], index))).toEqual(['marked(bank:m1)'])
  })

  it('marks a row whose partner is on a page not loaded', () => {
    const index = indexMatches([match('m1', 'bank', 'typed')])
    expect(shape(buildRowItems([txn('bank')], index))).toEqual(['marked(bank:m1)'])
  })

  it('keeps every pair of a row that is in two, oldest first', () => {
    // The map this replaced was last-wins: the older pair vanished.
    const older = match('m-old', 'bank-1', 'typed', '2026-11-28T01:00:00Z')
    const newer = match('m-new', 'bank-2', 'typed', '2026-12-01T19:59:00Z')
    const index = indexMatches([newer, older])
    expect(index.get('typed')?.map((m) => m.id)).toEqual(['m-old', 'm-new'])
    // Alone, the row is marked with the pair proposed first.
    expect(shape(buildRowItems([txn('typed')], index))).toEqual(['marked(typed:m-old)'])
  })

  it('draws each row once when one row is claimed by two partners in the list', () => {
    const older = match('m-old', 'bank-1', 'typed', '2026-11-28T01:00:00Z')
    const newer = match('m-new', 'bank-2', 'typed', '2026-12-01T19:59:00Z')
    const items = buildRowItems(
      [txn('typed'), txn('bank-1'), txn('bank-2')],
      indexMatches([older, newer])
    )
    expect(shape(items)).toEqual(['pair(typed+bank-1)', 'marked(bank-2:m-new)'])
    const ids = items.flatMap((it) =>
      it.kind === 'duplicate' ? [it.txn.id, it.partner.id] : [it.txn.id]
    )
    expect(ids.sort()).toEqual(['bank-1', 'bank-2', 'typed'])
  })

  it('pairs with a later partner when the first choice is elsewhere', () => {
    const elsewhere = match('m-old', 'bank-gone', 'typed', '2026-11-28T01:00:00Z')
    const here = match('m-new', 'bank-here', 'typed', '2026-12-01T19:59:00Z')
    const index = indexMatches([elsewhere, here])
    expect(shape(buildRowItems([txn('typed'), txn('bank-here')], index))).toEqual([
      'pair(typed+bank-here)',
    ])
  })
})
