/**
 * Which of the budget's bank connections an account belongs to. It used to be
 * `connections[0]` for every account, so with two banks the second bank's
 * accounts were sent to the first bank's feed, and showed its errors.
 */
import { describe, expect, it } from 'vitest'
import { connectionFor } from './simplefin'
import type { SimpleFINConnection } from '../types'

const first = { id: 'first', last_sync_error: 'Harborstone needs re-authenticating' }
const second = { id: 'second', last_sync_error: null }
const connections = [first, second] as SimpleFINConnection[]

describe('connectionFor', () => {
  it('is the one the account names, not the first listed', () => {
    expect(connectionFor({ simplefin_connection_id: 'second' }, connections)).toBe(second)
  })

  it('is nothing for an account that names none — the server settles that', () => {
    expect(connectionFor({ simplefin_connection_id: null }, connections)).toBeNull()
  })

  it('is nothing for a connection since removed, or before the list loads', () => {
    expect(connectionFor({ simplefin_connection_id: 'gone' }, connections)).toBeNull()
    expect(connectionFor({ simplefin_connection_id: 'first' }, undefined)).toBeNull()
  })
})
