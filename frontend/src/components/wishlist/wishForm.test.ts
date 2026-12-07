import { describe, expect, it } from 'vitest'
import type { WishlistLimits } from '../../api/wishlist'
import { makeWish } from '../../test-utils/factories'
import cooling from '../../../../shared/cooling_cases.json'
import {
  checkMark,
  coolOffChoices,
  coolOffHelp,
  coolingEnds,
  draftBody,
  draftOf,
  newDraft,
  parseCoolOffDays,
  possessive,
  priorityHelp,
  priorityLabel,
  priorityHolder,
  tookOverText,
} from './wishForm'

const LIMITS: WishlistLimits = {
  max_cooling_days: 365,
  max_name: 200,
  max_vendor: 120,
  max_url: 2000,
  max_notes: 10000,
  max_wait_reason: 500,
  max_let_go_reason: 500,
  max_tag: 40,
  max_price_note: 120,
  max_quantity: 999,
  max_quantity: 999,
}

const JANE = 'u-jane'

function filled(over: Partial<ReturnType<typeof newDraft>> = {}) {
  return { ...{ ...newDraft(30), owner: JANE }, name: 'Trekking poles', price: '119', ...over }
}

describe('when a cool-off ends (shared/cooling_cases.json, the server runs the same)', () => {
  for (const c of cooling.cases) {
    it(c.note, () => {
      expect(coolingEnds(c.added_on, c.days)).toBe(c.cooling_until)
    })
  }
})

describe('what a new item sends', () => {
  it('the typed fields, trimmed, the cool-off and nothing it was not given', () => {
    const { body } = draftBody(
      filled({ vendor: '  Trailhead Outfitters ', waitReason: ' ', notes: '' }),
      LIMITS
    )
    expect(body).toEqual({
      name: 'Trekking poles',
      vendor: 'Trailhead Outfitters',
      url: null,
      price: 119,
      quantity: 1,
      notes: null,
      wait_reason: null,
      owner_user_id: JANE,
      tag_ids: [],
      category_id: null,
      check_cadence: 'off',
      mark_kind: 'none',
      mark_value: null,
      cooling_days: 30,
    })
  })

  it('a price that is a sum is the sum; one that does not read is an error, never zero', () => {
    expect(draftBody(filled({ price: '100+19' }), LIMITS).body?.price).toBe(119)
    for (const price of ['', 'abc', '-5']) {
      const { body, errors } = draftBody(filled({ price }), LIMITS)
      expect(body).toBeNull()
      expect(errors?.price).toBe('Enter the price, like 119.00')
    }
  })

  it('needs a name, within the served limit', () => {
    expect(draftBody(filled({ name: '  ' }), LIMITS).errors?.name).toBe('Name the item')
    expect(draftBody(filled({ name: 'x'.repeat(201) }), LIMITS).errors?.name).toBe(
      'At most 200 characters'
    )
  })

  it('refuses a link that is not one', () => {
    expect(draftBody(filled({ url: 'trailhead.example/poles' }), LIMITS).errors?.url).toMatch(
      /http/
    )
  })

  it('asks for the priority and the picture from the link only when there are some', () => {
    const { body } = draftBody(
      filled({ priority: true, pictureUrl: 'https://trailhead.example/p.jpg' }),
      LIMITS
    )
    expect(body).toMatchObject({
      is_priority: true,
      picture_url: 'https://trailhead.example/p.jpg',
    })
    const plain = draftBody(filled(), LIMITS).body!
    expect('is_priority' in plain).toBe(false)
    expect('picture_url' in plain).toBe(false)
  })
})

describe('what an edit sends', () => {
  it('leaves the cool-off and the priority alone unless they changed', () => {
    const wish = makeWish({ is_priority: true })
    const { body } = draftBody(draftOf(wish), LIMITS, wish)
    expect(body).not.toHaveProperty('cooling_days')
    expect(body).not.toHaveProperty('is_priority')

    const changed = { ...draftOf(wish), coolingDays: 60, priority: false }
    expect(draftBody(changed, LIMITS, wish).body).toMatchObject({
      cooling_days: 60,
      is_priority: false,
    })
  })

  it('reads a served item back the way the form shows it', () => {
    const wish = makeWish({
      vendor: null,
      price: 1250,
      mark_kind: 'drop_pct',
      mark_value: 12.5,
      envelope: { category_id: 'c-hobbies', name: 'Hobbies', available: 420 },
    })
    expect(draftOf(wish)).toMatchObject({
      vendor: '',
      price: '1250.00',
      categoryId: 'c-hobbies',
      markKind: 'drop_pct',
      markValue: '12.5',
    })
    // And saves it unchanged.
    expect(draftBody(draftOf(wish), LIMITS, wish).body).toMatchObject({
      price: 1250,
      mark_kind: 'drop_pct',
      mark_value: 12.5,
      category_id: 'c-hobbies',
    })
  })
})

describe('a price mark', () => {
  it('a drop is a percentage between 0 and 100, as the server takes it', () => {
    expect(checkMark('drop_pct', '10')).toEqual({ kind: 'drop_pct', value: 10 })
    // The message said "between 1 and 99" while the check took 0.5 — and
    // the server takes anything above 0 and under 100.
    expect(checkMark('drop_pct', '0.5')).toEqual({ kind: 'drop_pct', value: 0.5 })
    expect(checkMark('drop_pct', '99.5')).toEqual({ kind: 'drop_pct', value: 99.5 })
    for (const typed of ['0', '100', '', 'ten']) {
      expect(checkMark('drop_pct', typed)).toEqual({
        error: 'A drop of more than 0 and less than 100 percent, like 10',
      })
    }
  })

  it('"at or under" is an amount, and a sum reads as one', () => {
    expect(checkMark('at_or_under', '90+9')).toEqual({ kind: 'at_or_under', value: 99 })
    expect(checkMark('at_or_under', '0')).toHaveProperty('error')
  })

  // Three client copies said "a mark needs an envelope": checkMark turned a
  // mark into none, the form's envelope picker wiped the mark, and the
  // item's picker sent mark_kind none. The server is the one home now — it
  // clears the mark of an item left with no envelope, in the same undo.
  it('without an envelope, what is typed is sent and the server decides', () => {
    const draft = filled({ categoryId: null, markKind: 'drop_pct', markValue: '10' })
    expect(draftBody(draft, LIMITS).body).toMatchObject({
      category_id: null,
      mark_kind: 'drop_pct',
      mark_value: 10,
    })
  })

  it('without an envelope, a mark that does not read is left out, not an error at a hidden box', () => {
    const { body, errors } = draftBody(
      filled({ categoryId: null, markKind: 'drop_pct', markValue: '' }),
      LIMITS
    )
    expect(errors).toBeNull()
    expect(body).not.toHaveProperty('mark_kind')
    expect(body).not.toHaveProperty('mark_value')
  })

  it('with an envelope, a mark that does not read is the error at its box', () => {
    const { body, errors } = draftBody(
      filled({ categoryId: 'c-hobbies', markKind: 'at_or_under', markValue: 'abc' }),
      LIMITS
    )
    expect(body).toBeNull()
    expect(errors).toEqual({ markValue: 'Enter a price, like 99.00' })
  })
})

describe('the cool-off choices', () => {
  it('offers the four lengths, the default and the current one, in order', () => {
    expect(coolOffChoices(30, 30)).toEqual([14, 30, 60, 90])
    expect(coolOffChoices(21, 45)).toEqual([14, 21, 30, 45, 60, 90])
    expect(coolOffChoices(0, 0)).toEqual([0, 14, 30, 60, 90])
  })

  it('names the default and when it ends', () => {
    expect(coolOffHelp(30, 30, 'Jan 4')).toBe('Ends Jan 4 · your default')
    expect(coolOffHelp(60, 30, 'Feb 3')).toBe('Ends Feb 3')
    expect(coolOffHelp(0, 30, 'Dec 5')).toBe('No wait')
    expect(coolOffHelp(0, 0, 'Dec 5')).toBe('No wait · your default')
  })
})

describe('the priority', () => {
  const desk = makeWish({
    id: 'desk',
    name: 'Standing desk frame',
    owner_user_id: JANE,
    is_priority: true,
  })
  const tent = makeWish({
    id: 'tent',
    name: 'Ultralight tent',
    owner_user_id: null,
    is_priority: true,
  })
  const bought = makeWish({ id: 'old', owner_user_id: JANE, is_priority: true, status: 'bought' })
  const items = [bought, desk, tent]

  it('names whose it would be', () => {
    expect(possessive('Jane')).toBe('Jane’s')
    expect(possessive(null)).toBe('the household’s')
  })

  // The form and the item each wrote possessive(…).replace(/^the/, 'The').
  it('names the priority flag, capitalised for a label', () => {
    expect(priorityLabel('Jane')).toBe('Jane’s priority')
    expect(priorityLabel(null)).toBe('The household’s priority')
  })

  it('finds the wanted item it would take over from, never itself', () => {
    expect(priorityHolder(items, JANE)?.id).toBe('desk')
    expect(priorityHolder(items, null)?.id).toBe('tent')
    expect(priorityHolder(items, 'u-sam')).toBeNull()
    expect(priorityHolder(items, JANE, 'desk')).toBeNull()
  })

  it('names the one this would replace, and nothing when there is none', () => {
    expect(priorityHelp(desk)).toBe('Replaces Standing desk frame')
    expect(priorityHelp(null)).toBeUndefined()
    expect(tookOverText(desk)).toBe('Replaced Standing desk frame')
  })
})

describe('parseCoolOffDays', () => {
  it.each([
    ['30', 30],
    [' 14 ', 14],
    ['0', 0],
    ['365', 365],
  ])('reads %j as %i days', (typed, days) => {
    expect(parseCoolOffDays(typed, 365)).toEqual({ days, error: null })
  })

  it.each(['', '  ', '14.5', '-3', '1e2', 'two weeks'])(
    'refuses %j rather than reading it as 0',
    (typed) => {
      expect(parseCoolOffDays(typed, 365)).toEqual({ days: null, error: 'Whole days, 0 to 365.' })
    }
  )

  it('holds to the served limit', () => {
    expect(parseCoolOffDays('366', 365)).toEqual({ days: null, error: 'At most 365 days.' })
    expect(parseCoolOffDays('90', 60).error).toBe('At most 60 days.')
  })
})
