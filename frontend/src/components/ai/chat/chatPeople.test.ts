import { describe, expect, it } from 'vitest'
import { askerLabel, someoneElse } from './chatPeople'

const sam = { user_id: 'u-sam', user_name: 'Sam Rivera' }

describe('someoneElse', () => {
  it('names the writer when it is not the person looking', () => {
    expect(someoneElse(sam, 'u-jane')).toBe('Sam Rivera')
  })

  it('says nothing about your own', () => {
    expect(someoneElse(sam, 'u-sam')).toBeNull()
  })

  it('says nothing when the writer was never recorded', () => {
    expect(someoneElse({ user_id: null, user_name: null }, 'u-jane')).toBeNull()
  })

  it('says nothing until it knows who is signed in', () => {
    expect(someoneElse(sam, undefined)).toBeNull()
    expect(someoneElse(sam, null)).toBeNull()
  })

  it('still marks it as not yours when the name is gone', () => {
    expect(someoneElse({ user_id: 'u-old', user_name: null }, 'u-jane')).toBe('Someone else')
  })
})

describe('askerLabel', () => {
  it('is You for your own question and the name for another', () => {
    expect(askerLabel(sam, 'u-sam')).toBe('You')
    expect(askerLabel(sam, 'u-jane')).toBe('Sam Rivera')
  })
})
