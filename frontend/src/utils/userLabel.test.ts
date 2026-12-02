import { describe, expect, it } from 'vitest'
import { userLabel } from './userLabel'

describe('userLabel', () => {
  it('is the display name when there is one', () => {
    expect(userLabel({ display_name: 'Jane Doe', email: 'jane@example.com' })).toBe('Jane Doe')
  })

  it('is the whole email until there is', () => {
    expect(userLabel({ display_name: null, email: 'jane@example.com' })).toBe('jane@example.com')
    expect(userLabel({ display_name: '', email: 'jane@example.com' })).toBe('jane@example.com')
  })
})
