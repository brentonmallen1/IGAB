import { describe, it, expect } from 'vitest'
import {
  coolingUntil,
  envelopeCell,
  envelopeName,
  impactLabel,
  reachAnswer,
  reachLabel,
  stillWantedLine,
} from './wishlistCopy'
import type { Wish } from '../../../api/wishlist'

const fmt = { formatMoney: (n: number) => `$${n}`, formatDate: (s: string) => s }

function wish(over: Partial<Wish>): Wish {
  return {
    id: 'w',
    project_id: null,
    owner_user_id: null,
    price_seen: null,
    name: 'W',
    url: null,
    notes: null,
    wait_reason: null,
    cost: 100,
    priority: 0,
    is_priority: false,
    status: 'open',
    funding: {
      mode: 'existing',
      category_id: 'c',
      category_name: 'Bike Fund',
      inherited: false,
      owns_envelope: false,
      target_date: null,
    },
    cooling_until: null,
    cooling: false,
    last_affirmed_at: null,
    affirmed_on: null,
    review_due: false,
    done_at: null,
    dropped_at: null,
    settlement: null,
    added_on: '2026-08-01',
    created_at: '2026-08-01',
    reach: null,
    ...over,
  }
}

describe('impactLabel', () => {
  it('speaks in weeks under a month and half-months above', () => {
    expect(impactLabel(0.25)).toBe('about 1 week further away')
    expect(impactLabel(0.6)).toBe('about 3 weeks further away')
    expect(impactLabel(1)).toBe('about 1 month further away')
    expect(impactLabel(1.4)).toBe('about 1½ months further away')
    expect(impactLabel(2.1)).toBe('about 2 months further away')
  })

  it('says nothing when there is no pace', () => {
    expect(impactLabel(null)).toBeNull()
    expect(impactLabel(0)).toBeNull()
  })
})

describe('reachLabel', () => {
  it('names each state', () => {
    expect(
      reachLabel(
        wish({ reach: { state: 'now', months: 0, date: null, ahead_cost: 0, progress: 1 } }),
        fmt
      )
    ).toBe('you can afford this now')
    expect(
      reachLabel(
        wish({
          reach: {
            state: 'months',
            months: 8,
            date: '2027-04-26',
            ahead_cost: 0,
            progress: 0.3,
          },
        }),
        fmt
      )
    ).toBe('about 8 months (2027-04-26)')
    expect(
      reachLabel(
        wish({
          reach: { state: 'no_rate', months: null, date: null, ahead_cost: 0, progress: 0 },
        }),
        fmt
      )
    ).toMatch(/nothing assigned/)
    expect(
      reachLabel(
        wish({
          funding: {
            mode: 'none',
            category_id: null,
            category_name: null,
            inherited: false,
            owns_envelope: false,
            target_date: null,
          },
          reach: { state: 'unlinked', months: null, date: null, ahead_cost: 0, progress: 0 },
        }),
        fmt
      )
    ).toMatch(/not linked/)
  })
})

describe('stillWantedLine', () => {
  it('reads the served window and counts', () => {
    expect(stillWantedLine({ count: 2, of: 5, months: 3 })).toBe(
      'Added over 3 months ago and still wanted: 2 of 5'
    )
    expect(stillWantedLine({ count: 0, of: 0, months: 3 })).toBeNull()
  })
})

describe('the decisions the card and the table share', () => {
  const months = { state: 'months' as const, months: 3, date: null, ahead_cost: 0, progress: 0 }

  it('answers how close a wish is', () => {
    expect(reachAnswer(wish({ reach: months }))).toBe('months')
    expect(reachAnswer(wish({ reach: { ...months, state: 'now' } }))).toBe('now')
    expect(reachAnswer(wish({ reach: { ...months, state: 'no_rate' } }))).toBe('no_rate')
  })

  it('is "no envelope" however a wish comes to have none', () => {
    expect(reachAnswer(wish({ reach: null }))).toBe('none')
    expect(reachAnswer(wish({ reach: { ...months, state: 'unlinked' } }))).toBe('none')
    const unfunded = wish({ reach: months })
    unfunded.funding = { ...unfunded.funding, mode: 'none' }
    expect(reachAnswer(unfunded)).toBe('none')
  })

  it("names the envelope, and says when it is the project's", () => {
    expect(envelopeName(wish({}))).toBe('Bike Fund')
    expect(envelopeCell(wish({}))).toBe('Bike Fund')
    const inherited = wish({})
    inherited.funding = { ...inherited.funding, inherited: true }
    expect(envelopeCell(inherited)).toBe('Bike Fund (project)')
    const none = wish({})
    none.funding = { ...none.funding, mode: 'none' }
    expect(envelopeName(none)).toBeNull()
    expect(envelopeCell(none)).toBeNull()
  })

  it('gives a cooling-off date only while it is still running', () => {
    expect(coolingUntil(wish({ cooling: true, cooling_until: '2026-09-29' }))).toBe('2026-09-29')
    expect(coolingUntil(wish({ cooling: false, cooling_until: '2026-09-01' }))).toBeNull()
    expect(coolingUntil(wish({}))).toBeNull()
  })
})
