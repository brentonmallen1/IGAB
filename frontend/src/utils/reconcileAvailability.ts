import type { Account } from '../types'

/**
 * Whether the Reconcile button has anything to do — one answer for every
 * place that offers it (the account header, the phone header's button, the
 * phone Tools sheet).
 *
 * Reported from an account whose every row was reconciled: the button still
 * invited another pass, which opened a statement prompt over nothing.
 *
 * The count is the server's (`unreconciled_count`, on
 * txn_filters.awaiting_reconcile) — a paged register cannot be counted here.
 * Turning it into "offer the button or not" is presentation of that fact,
 * which the server never decides, so it lives here once.
 *
 * Three ways it stays available:
 *  - never reconciled: the first reconcile is how an account gets its
 *    starting point, rows or no rows;
 *  - rows waiting: the ordinary case;
 *  - a drift fault: the ledger disagrees with the bank on a reconciled
 *    account, and a reconcile is how the adjustment is written — with
 *    nothing unreconciled that is the only door to it.
 */
export type ReconcileAvailability = { available: true } | { available: false; reason: string }

export const NOTHING_TO_RECONCILE = 'Every transaction on this account is already reconciled.'

export function reconcileAvailability(
  account: Pick<Account, 'last_reconciled_at' | 'unreconciled_count' | 'bank_drift_is_fault'>
): ReconcileAvailability {
  if (account.last_reconciled_at === null) return { available: true }
  if (account.unreconciled_count > 0) return { available: true }
  if (account.bank_drift_is_fault) return { available: true }
  return { available: false, reason: NOTHING_TO_RECONCILE }
}
