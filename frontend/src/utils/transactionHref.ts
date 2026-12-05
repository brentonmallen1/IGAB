/**
 * The address that shows one transaction: its account's register, with the
 * row called out (`?highlight=`, which the register reveals — see
 * `highlightReveal.ts`).
 *
 * Five places built this string by hand and one of them had drifted: the AI
 * activity list sent "View" to All transactions instead of the row's account,
 * where the account's header, balance and tools are not. Each also had its
 * own idea of which id to name.
 *
 * - **The account's register when the account is known.** All transactions is
 *   the fallback for a row whose account was not served, never the choice.
 * - **A split line is shown as its parent.** The register draws the parent
 *   row and its lines under it; a line's own id is no row there.
 */
export function transactionHref(txn: {
  id: string
  account_id: string | null | undefined
  parent_transaction_id?: string | null
}): string {
  const row = txn.parent_transaction_id ?? txn.id
  const base = txn.account_id ? `/accounts/${txn.account_id}` : '/transactions'
  return `${base}?highlight=${row}`
}
