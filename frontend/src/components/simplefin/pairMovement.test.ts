import { describe, expect, it } from 'vitest'
import { pairMovement } from './pairMovement'

const accounts = [
  { id: 'chk', name: 'Harborstone Checking', on_budget: true, classification: 'asset' as const },
  { id: 'sav', name: 'Cascade Point HYSA', on_budget: true, classification: 'asset' as const },
  { id: 'card', name: 'Sapphire Visa', on_budget: true, classification: 'liability' as const },
]
const row = (account_id: string, amount: number, counterpart: string | null = null) => ({
  account_id,
  amount,
  transfer_id: counterpart && 't1',
  counterpart_account_id: counterpart,
})

describe('pairMovement', () => {
  it('reads the same payment from either account and either row', () => {
    const paid = {
      label: 'Credit card payment',
      noun: 'payment',
      isCard: true,
      from: 'Harborstone Checking',
      to: 'Sapphire Visa',
    }
    expect(pairMovement(row('card', 180), row('card', 180, 'chk'), accounts)).toEqual(paid)
    expect(pairMovement(row('chk', -180, 'card'), row('chk', -180), accounts)).toEqual(paid)
  })

  it('calls savings a transfer, and money off a card one too', () => {
    const moved = pairMovement(row('chk', -50), row('chk', -50, 'sav'), accounts)
    expect(moved).toMatchObject({ label: 'Transfer', to: 'Cascade Point HYSA' })
    const advance = pairMovement(row('card', -50), row('card', -50, 'chk'), accounts)
    expect(advance).toMatchObject({ label: 'Transfer', from: 'Sapphire Visa' })
  })

  it('is null for a purchase, and unnamed while accounts load', () => {
    expect(pairMovement(row('card', -20), row('card', -20), accounts)).toBeNull()
    expect(pairMovement(row('chk', -5), row('chk', -5, 'card'), [])).toMatchObject({
      from: null,
      to: null,
    })
  })
})
