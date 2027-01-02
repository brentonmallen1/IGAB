import type { Account, Transaction } from '../../types'
import { isCardAccount } from '../../utils/accountKinds'

export interface PairMovement {
  label: string
  /** For "the same …" in a sentence. */
  noun: string
  isCard: boolean
  /** Names, null while the account list is loading. */
  from: string | null
  to: string | null
}

type Leg = Pick<Transaction, 'account_id' | 'amount' | 'transfer_id' | 'counterpart_account_id'>

/**
 * What a suspected duplicate is, when it is money moving between two of the
 * budget's accounts: a credit card payment, or any other transfer. Null for a
 * plain purchase. Either row may be the transfer leg; both sit on the same
 * account, so either row's sign says which way the money went.
 */
export function pairMovement(
  a: Leg,
  b: Leg,
  accounts: readonly Pick<Account, 'id' | 'name' | 'on_budget' | 'classification'>[]
): PairMovement | null {
  const leg = [a, b].find((row) => row.counterpart_account_id || row.transfer_id)
  if (!leg) return null
  const here = accounts.find((x) => x.id === leg.account_id)
  const there = accounts.find((x) => x.id === leg.counterpart_account_id)
  const [from, to] = leg.amount < 0 ? [here, there] : [there, here]
  // Money arriving on a card is a payment. Money leaving one is an advance.
  const isCard = !!to && isCardAccount(to)
  return {
    label: isCard ? 'Credit card payment' : 'Transfer',
    noun: isCard ? 'payment' : 'transfer',
    isCard,
    from: from?.name ?? null,
    to: to?.name ?? null,
  }
}
