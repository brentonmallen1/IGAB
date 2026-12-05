import type { Transaction, TransactionMatch } from '../../../types'

/**
 * Which rows of a register list are drawn as "this may be a duplicate" — the
 * one place that decides it, for every section of the register and for both
 * registers (one account, all accounts).
 *
 * Which pairs are open is the server's (`GET …/pending-matches`,
 * `GET /simplefin/matches`). Turning that list into units to draw is
 * presentation of it, which the server never decides, so it lives here.
 *
 * It used to live inside TransactionTable as a closure, with two gaps that
 * made suggestions invisible exactly where they are most common:
 *
 *  - A pair was drawn only when BOTH rows were in the list being built, and
 *    the register builds its sections separately. A row the person typed
 *    sits in the main list; the bank's copy of it sits in Pending or in
 *    Needs review until it is approved. Neither got a mark. The account
 *    banner still counted the pair, so the page said "1 possible duplicate"
 *    and showed none.
 *  - The map from row to pair was last-wins, so a row in two open pairs
 *    silently lost one of them.
 *
 * (The third gap was the caller's: the all-accounts register never loaded
 * pairs at all — see `usePendingMatchesForRegister`.)
 */
export type RowItem =
  | {
      kind: 'single'
      key: string
      txn: Transaction
      /** An open pair this row belongs to whose other row is not in this
       *  list — another section, or a page not loaded. Drawn as a mark on
       *  the row that opens the review. Absent for an ordinary row. */
      match?: TransactionMatch
    }
  | {
      kind: 'duplicate'
      key: string
      txn: Transaction
      partner: Transaction
      match: TransactionMatch
    }

export type MatchIndex = ReadonlyMap<string, readonly TransactionMatch[]>

/** Every open pair each row belongs to, oldest first — the order they were
 *  proposed in, so the pair a row is drawn with does not change when a newer
 *  one is queued beside it. */
export function indexMatches(matches: readonly TransactionMatch[]): MatchIndex {
  const ordered = [...matches].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)
  )
  const index = new Map<string, TransactionMatch[]>()
  for (const match of ordered) {
    for (const id of [match.synced_transaction_id, match.manual_transaction_id]) {
      const held = index.get(id)
      if (held) held.push(match)
      else index.set(id, [match])
    }
  }
  return index
}

export function partnerId(match: TransactionMatch, rowId: string): string {
  return match.synced_transaction_id === rowId
    ? match.manual_transaction_id
    : match.synced_transaction_id
}

/**
 * Group a list of rows into units to draw, in the list's own order: a pair
 * sharing one bar when both rows are here, a marked single row when only one
 * is, a plain row otherwise. Every row appears exactly once.
 */
export function buildRowItems(txns: readonly Transaction[], index: MatchIndex): RowItem[] {
  const here = new Map(txns.map((t) => [t.id, t]))
  const drawn = new Set<string>()
  const items: RowItem[] = []

  for (const txn of txns) {
    if (drawn.has(txn.id)) continue
    drawn.add(txn.id)

    const matches = index.get(txn.id) ?? []
    const together = matches.find((m) => {
      const other = partnerId(m, txn.id)
      return here.has(other) && !drawn.has(other)
    })
    if (together) {
      const partner = here.get(partnerId(together, txn.id))!
      drawn.add(partner.id)
      items.push({ kind: 'duplicate', key: together.id, txn, partner, match: together })
      continue
    }

    // Its pair is elsewhere — or its partner here was already drawn with
    // another row. Either way the row still says so.
    const apart = matches[0]
    items.push(
      apart
        ? { kind: 'single', key: txn.id, txn, match: apart }
        : { kind: 'single', key: txn.id, txn }
    )
  }

  return items
}
