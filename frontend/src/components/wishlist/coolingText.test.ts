import { describe, expect, it } from 'vitest'
import { coolingText } from './coolingText'

const fmt = (iso: string) => `<${iso}>`

describe('coolingText', () => {
  it('says there is none when the item has no cool-off', () => {
    expect(coolingText({ until: null, days_left: 0, days_past: null }, fmt)).toBe('No cool-off')
  })

  it('names the end date and the days left while it runs', () => {
    expect(coolingText({ until: '2026-12-20', days_left: 14, days_past: null }, fmt)).toBe(
      'Cooling off until <2026-12-20> · 14 days left'
    )
  })

  it('says "1 day", not "1 days"', () => {
    expect(coolingText({ until: '2026-12-07', days_left: 1, days_past: null }, fmt)).toBe(
      'Cooling off until <2026-12-07> · 1 day left'
    )
    expect(coolingText({ until: '2026-12-05', days_left: 0, days_past: 1 }, fmt)).toBe(
      'Cool-off ended 1 day ago'
    )
  })

  it('reads the day it ends as ended today', () => {
    expect(coolingText({ until: '2026-12-06', days_left: 0, days_past: 0 }, fmt)).toBe(
      'Cool-off ended today'
    )
  })

  it('counts the days since it ended', () => {
    expect(coolingText({ until: '2026-11-06', days_left: 0, days_past: 30 }, fmt)).toBe(
      'Cool-off ended 30 days ago'
    )
  })
})
