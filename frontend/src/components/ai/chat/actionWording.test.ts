import { describe, expect, it } from 'vitest'
import type { ChatAction } from '../../../api/aiChat'
import { actionWording, awaitsDecision } from './actionWording'

const formats = { money: (n: number) => `$${n.toFixed(2)}`, month: () => 'September 2026' }

const action = (over: Partial<ChatAction> = {}): ChatAction => ({
  id: 'a1',
  kind: 'move_money',
  status: 'pending',
  auto: false,
  amount: 40,
  month: '2026-09-01',
  from_name: 'Fun Money',
  to_name: 'Groceries',
  previous: null,
  error: null,
  batch_id: null,
  ...over,
})

describe('actionWording', () => {
  it('words a move with both ends and the month', () => {
    expect(actionWording(action(), formats)).toEqual({
      title: 'Move $40.00',
      detail: 'Fun Money → Groceries · September 2026',
      outcome: null,
      tone: 'pending',
    })
  })

  it('words money coming out of Ready to Assign', () => {
    const w = actionWording(action({ from_name: 'Ready to Assign' }), formats)
    expect(w.detail).toBe('Ready to Assign → Groceries · September 2026')
  })

  it('words a cover by the envelope it rescues', () => {
    const w = actionWording(
      action({ kind: 'cover_overspending', to_name: 'Dining Out', amount: 45 }),
      formats
    )
    expect(w.title).toBe('Cover Dining Out with $45.00')
    expect(w.detail).toBe('From Fun Money · September 2026')
  })

  it('says what an assigned amount is now, beside what it would become', () => {
    const w = actionWording(
      action({ kind: 'set_assigned', amount: 450, previous: 400, from_name: null }),
      formats
    )
    expect(w.title).toBe('Set Groceries to $450.00')
    expect(w.detail).toBe('Assigned is $400.00 now · September 2026')
  })

  it('still reads when the kind is one this version does not know', () => {
    expect(actionWording(action({ kind: 'something_new' }), formats).title).toBe(
      'A change to your budget'
    )
  })

  it('tells a change you confirmed from one that was never asked about', () => {
    expect(actionWording(action({ status: 'applied' }), formats).outcome).toBe('Done')
    expect(actionWording(action({ status: 'applied', auto: true }), formats).outcome).toBe(
      'Done without asking, as your settings allow'
    )
  })

  it('says a cancelled change changed nothing', () => {
    expect(actionWording(action({ status: 'cancelled' }), formats)).toMatchObject({
      outcome: 'Cancelled. Nothing changed.',
      tone: 'off',
    })
  })

  it("gives the budget's reason when it refused", () => {
    expect(
      actionWording(action({ status: 'failed', error: 'That month is closed.' }), formats)
    ).toMatchObject({ outcome: 'Not done: That month is closed.', tone: 'failed' })
    expect(actionWording(action({ status: 'failed' }), formats).outcome).toBe(
      'Not done: the budget refused it'
    )
  })
})

describe('a wish proposed from the chat', () => {
  const wish = (over: Partial<ChatAction> = {}) =>
    action({ kind: 'add_wish', to_name: 'Oak desk', amount: 349, cooling_days: 14, ...over })

  it('names the site of the page it keeps', () => {
    expect(actionWording(wish({ url: 'https://shop.example.com/desks/oak' }), formats).detail).toBe(
      '$349.00 · 14-day cool-off · with the link to shop.example.com'
    )
  })

  it('says nothing of a link when there is none', () => {
    expect(actionWording(wish(), formats).detail).toBe('$349.00 · 14-day cool-off')
  })

  it('names the vendor and the tags the chat gave it', () => {
    expect(
      actionWording(wish({ vendor: 'Trailhead', tags: ['Outdoors', 'Gear'] }), formats).detail
    ).toBe('$349.00 · from Trailhead · tagged Outdoors, Gear · 14-day cool-off')
  })

  it('reads a proposal made before vendor and tags existed', () => {
    expect(actionWording(wish({ vendor: undefined, tags: undefined }), formats).detail).toBe(
      '$349.00 · 14-day cool-off'
    )
  })
})

describe('awaitsDecision', () => {
  it('is only a proposal nobody has decided', () => {
    expect(awaitsDecision(action())).toBe(true)
    for (const status of ['applied', 'cancelled', 'failed']) {
      expect(awaitsDecision(action({ status }))).toBe(false)
    }
  })
})
