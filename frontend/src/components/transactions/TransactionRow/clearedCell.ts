import type { Transaction } from '../../../types'

/**
 * What the cleared column says about a row, and in what words.
 *
 * Five states, not the four values of `cleared`. The fifth — bank-pending —
 * is the person's own row matched to a charge the bank has only authorised.
 * It is served (`Transaction.bank_pending`; the rule is the server's
 * `USER_ROW_ON_HOLD`) and it used to have no drawing of its own: the row's
 * link icon said "matched to your bank" while this column said "not yet
 * confirmed by the bank", both true and neither one the answer.
 */
export type ClearedCellState = 'reconciled' | 'pending' | 'bank_pending' | 'uncleared' | 'cleared'

export function clearedCellState(
  txn: Pick<Transaction, 'cleared' | 'bank_pending'>
): ClearedCellState {
  if (txn.cleared === 'reconciled') return 'reconciled'
  if (txn.cleared === 'pending') return 'pending'
  // Only ever true of an uncleared row; asked first so the reason reads here.
  if (txn.bank_pending) return 'bank_pending'
  return txn.cleared === 'uncleared' ? 'uncleared' : 'cleared'
}

export const CLEARED_CELL: Record<
  ClearedCellState,
  { name: string; tooltip: string; label: string }
> = {
  reconciled: {
    name: 'Reconciled',
    tooltip: 'Reconciled — locked. Click to unlock (unreconcile).',
    label: 'Reconciled transaction — click to unreconcile',
  },
  pending: {
    name: 'Pending',
    tooltip:
      'Pending — the bank reports a hold that has not posted. Not counted in balances until it does.',
    label: 'Pending',
  },
  bank_pending: {
    name: 'Bank-pending',
    tooltip:
      'Bank-pending — matched to a charge your bank has not posted yet. It clears by itself when the charge posts. Click to mark cleared now.',
    label: 'Bank-pending — mark cleared',
  },
  uncleared: {
    name: 'Uncleared',
    tooltip: 'Uncleared — entered by you, not yet confirmed by the bank. Click to mark cleared.',
    label: 'Uncleared — mark cleared',
  },
  cleared: {
    name: 'Cleared',
    tooltip: 'Cleared — confirmed by the bank. Click to mark uncleared.',
    label: 'Cleared — mark uncleared',
  },
}
