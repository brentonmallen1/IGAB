import { describe, expect, it } from 'vitest'
import type { BankMatch } from '../types'
import { bankMatchMessage } from './bankMatchMessage'

const match = (action: BankMatch['action']): BankMatch => ({
  action,
  match_id: 'm-1',
  bank_transaction_id: 't-bank',
  batch_id: action === 'merged' ? 'b-1' : null,
})

describe('bankMatchMessage', () => {
  it('says nothing when there was no bank copy', () => {
    expect(bankMatchMessage(null)).toBeNull()
    expect(bankMatchMessage(undefined)).toBeNull()
  })

  it('says the two rows became one', () => {
    expect(bankMatchMessage(match('merged'))).toMatch(/one row now/)
  })

  it('says where to find a pair that was only proposed', () => {
    expect(bankMatchMessage(match('review'))).toMatch(/marked in the register/)
  })
})
