import { describe, expect, it } from 'vitest'
import { assetPicker, leftOutAfter, leftOutNote, staleNote, statedNote } from './netWorthView'

const money = (n: number) => `$${n.toLocaleString('en-US')}`
const day = (d: string) => `<${d}>`

const HOUSE = {
  kind: 'stated_asset' as const,
  id: 'h',
  name: 'Maple St House',
  value: 310000,
  as_of: '2026-09-02',
}
const LOAN = {
  kind: 'manual_debt' as const,
  id: 'l',
  name: 'Jane Doe IOU',
  value: 800,
  as_of: null,
}

describe('statedNote', () => {
  it('names each stated value with the day it was true', () => {
    expect(statedNote([HOUSE, LOAN], 'stated_asset', money, day)).toBe(
      'Assets include $310,000 of stated value, with no account behind it — Maple St House as of <2026-09-02>.'
    )
  })

  it('a debt with no dated balance says so', () => {
    expect(statedNote([HOUSE, LOAN], 'manual_debt', money, day)).toBe(
      'Liabilities include $800 of debt tracked by hand, with no account behind it — Jane Doe IOU (no date recorded).'
    )
  })

  it('totals several of a kind and lists each', () => {
    const car = { ...HOUSE, id: 'c', name: 'Cedar Wagon', value: 9000, as_of: '2026-07-01' }
    expect(statedNote([HOUSE, car], 'stated_asset', money, day)).toContain(
      '$319,000 of stated value, with no account behind it — Maple St House as of <2026-09-02>; Cedar Wagon as of <2026-07-01>.'
    )
  })

  it('none of a kind is no note', () => {
    expect(statedNote([HOUSE], 'manual_debt', money, day)).toBeNull()
  })
})

describe('staleNote', () => {
  it('lists each flat line with when it last moved', () => {
    expect(
      staleNote(
        [
          { kind: 'manual_debt', id: 'l', name: 'Jane Doe IOU', last_changed: null },
          {
            kind: 'account',
            id: 'a',
            name: 'Harborstone Checking',
            last_changed: '2026-07-10',
          },
        ],
        60,
        day
      )
    ).toBe(
      'Unchanged for 60+ days, so flat on the chart because nothing updated them: Jane Doe IOU (no date recorded), Harborstone Checking (last moved <2026-07-10>).'
    )
  })

  it('one reads as it', () => {
    expect(
      staleNote(
        [{ kind: 'account', id: 'a', name: 'Harborstone Checking', last_changed: '2026-07-10' }],
        60,
        day
      )
    ).toContain('nothing updated it:')
  })

  it('none is no note', () => {
    expect(staleNote([], 60, day)).toBeNull()
  })
})

describe('the Assets picker', () => {
  const house = { id: 'h', name: 'Harborstone House', counted: true }
  const wagon = { id: 'w', name: 'Cedar Wagon', counted: true }

  it('ticks every asset that counts, and says "All" while every one does', () => {
    expect(assetPicker([house, wagon])).toEqual({
      options: [
        { id: 'h', label: 'Harborstone House' },
        { id: 'w', label: 'Cedar Wagon' },
      ],
      selectedIds: ['h', 'w'],
      summary: { label: 'All', active: false },
    })
  })

  it('names the one that counts, or how many of how many', () => {
    const three = [house, { ...wagon, counted: false }, { id: 'b', name: 'Boat', counted: true }]
    expect(assetPicker([house, { ...wagon, counted: false }]).summary).toEqual({
      label: 'Harborstone House',
      active: true,
    })
    expect(assetPicker(three).summary.label).toBe('2 of 3')
  })

  it('unticking the only asset leaves it out, and says "None"', () => {
    // It used to: an empty choice meant "count everything", so a budget whose
    // only asset was the house could never see itself without it.
    expect(leftOutAfter([], [house])).toEqual(['h'])
    expect(assetPicker([{ ...house, counted: false }]).summary).toEqual({
      label: 'None',
      active: true,
    })
  })

  it('leaves out what is not ticked, and nothing when everything is', () => {
    expect(leftOutAfter(['h'], [house, wagon])).toEqual(['w'])
    expect(leftOutAfter(['h', 'w'], [house, wagon])).toEqual([])
  })

  it('names what is left out, and says nothing otherwise', () => {
    expect(leftOutNote([house, { ...wagon, counted: false }])).toBe('Leaves out: Cedar Wagon')
    expect(leftOutNote([house, wagon])).toBeNull()
  })
})
