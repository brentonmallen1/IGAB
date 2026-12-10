import { describe, expect, it } from 'vitest'
import { checkOutcome, nextCheckLabel } from './valueOnline'

const money = (n: number) => `$${n.toLocaleString('en-US')}`
const base = {
  recorded_value: null,
  register_note: null,
  landed: 2,
  failed: null,
  last_error: null,
}

describe('checkOutcome', () => {
  it('says what was recorded, and what failed beside it', () => {
    expect(checkOutcome({ ...base, recorded_value: 21400 }, money)).toEqual({
      kind: 'recorded',
      text: 'Recorded $21,400',
    })
    expect(
      checkOutcome({ ...base, recorded_value: 21400, failed: '1 figure failed' }, money).text
    ).toBe('Recorded $21,400 · 1 figure failed')
  })

  it('passes on why the register was left alone', () => {
    const note = 'A value typed by hand today stands.'
    expect(checkOutcome({ ...base, register_note: note }, money)).toEqual({
      kind: 'note',
      text: note,
    })
  })

  it('is an error when nothing answered, with the served reason', () => {
    expect(checkOutcome({ ...base, landed: 0, last_error: 'No key' }, money)).toEqual({
      kind: 'error',
      text: 'No key',
    })
    expect(checkOutcome({ ...base, landed: 0 }, money).text).toBe('Nothing answered.')
  })

  it('reads quietly when figures landed and nothing new was recorded', () => {
    expect(checkOutcome(base, money)).toEqual({ kind: 'read', text: 'Read' })
  })
})

describe('nextCheckLabel', () => {
  const date = (d: string) => `on ${d}`
  it('is Off when the budget reads nothing on a schedule, or this asset is switched off', () => {
    expect(nextCheckLabel('off', true, '2027-01-10', date)).toBe('Off')
    expect(nextCheckLabel('monthly', false, '2027-01-10', date)).toBe('Off')
  })

  it('names the day, or the next run when none is set yet', () => {
    expect(nextCheckLabel('monthly', true, '2027-01-10', date)).toBe('on 2027-01-10')
    expect(nextCheckLabel('weekly', true, null, date)).toBe('Next run')
  })
})
