import type { PayeeWithCount } from '../../api/payees'

export type PayeeSortKey = 'name' | 'transactions' | 'lastUsed'

/**
 * Is nothing using this payee?
 *
 * No transactions, no scheduled transactions, and no match pattern or
 * bank-name samples. The last pair matters: a payee with a pattern and no
 * transactions yet is still doing a job — it is where the next import of that
 * bank name will land — so it is not a leftover, and "Select unused" leaves
 * it alone. It can still be deleted by hand.
 *
 * A client rule on served facts: the server will delete any payee it is
 * asked to, so this only decides which rows one button selects.
 */
export function isUnusedPayee(p: PayeeWithCount): boolean {
  return (
    p.transaction_count === 0 &&
    p.scheduled_count === 0 &&
    !p.match_pattern &&
    p.mapping_samples.length === 0
  )
}

/**
 * Payees in the order a column asks for. Ties fall back to the name, so a
 * column of zeroes still reads alphabetically instead of in whatever order
 * the rows arrived. A payee never used sorts as older than any date.
 */
export function sortPayees<T extends PayeeWithCount>(
  payees: readonly T[],
  key: PayeeSortKey,
  descending: boolean
): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name)
  const primary = (a: T, b: T): number => {
    if (key === 'name') return byName(a, b)
    if (key === 'transactions') return a.transaction_count - b.transaction_count
    // ISO dates compare as strings; '' sorts before every one of them.
    return (a.last_used ?? '').localeCompare(b.last_used ?? '')
  }
  return [...payees].sort((a, b) => {
    const cmp = primary(a, b)
    if (cmp !== 0) return descending ? -cmp : cmp
    return byName(a, b)
  })
}

/**
 * What is still selected once some payees are gone: the selection, minus
 * exactly those. A row's own Delete goes through the same bulk delete as the
 * selection bar, and clearing the whole selection after it threw away a
 * selection the person had built for something else.
 */
export function selectionAfterDelete(
  selected: ReadonlySet<string>,
  deleted: readonly string[]
): string[] {
  const gone = new Set(deleted)
  return [...selected].filter((id) => !gone.has(id))
}

/** What deleting these payees costs, for the confirmation. One payee is "it". */
export function deleteWarning(payees: readonly PayeeWithCount[]): string {
  const transactions = payees.reduce((sum, p) => sum + p.transaction_count, 0)
  const scheduled = payees.reduce((sum, p) => sum + p.scheduled_count, 0)
  const parts: string[] = []
  if (transactions > 0) {
    parts.push(`${transactions} transaction${transactions === 1 ? '' : 's'}`)
  }
  if (scheduled > 0) {
    parts.push(`${scheduled} scheduled transaction${scheduled === 1 ? '' : 's'}`)
  }
  if (parts.length === 0) return payees.length === 1 ? 'Nothing uses it.' : 'Nothing uses them.'
  return `${parts.join(' and ')} will have no payee.`
}
