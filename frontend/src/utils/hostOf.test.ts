import { describe, expect, it } from 'vitest'
import { hostOf } from './hostOf'

describe('hostOf', () => {
  it('is the host name of a link', () => {
    expect(hostOf('https://shop.example.com/desks/oak?x=1')).toBe('shop.example.com')
  })

  it('is the text itself when it is not a link', () => {
    expect(hostOf('not a link')).toBe('not a link')
  })
})
