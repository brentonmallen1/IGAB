import { describe, expect, it } from 'vitest'
import type { ChatMemory } from '../../../api/aiChat'
import shared from '../../../../../shared/ai_memory_vocab.json'
import { MEMORY_DECISIONS, MEMORY_KINDS } from '../../../api/aiChat'
import { memoryKind, memoryLine } from './memoryWording'

const money = (n: number) => `$${n.toFixed(2)}`

const memory = (over: Partial<ChatMemory> = {}): ChatMemory => ({
  id: 'm1',
  kind: 'item',
  text: 'Standing desk',
  amount: 350,
  decision: 'waiting',
  note: 'After the move.',
  user_id: 'u-jane',
  user_name: 'Jane Doe',
  created_at: null,
  updated_at: null,
  ...over,
})

describe('memoryLine', () => {
  it('says the thing, its price and what was decided', () => {
    expect(memoryLine(memory(), money)).toBe('Standing desk · $350.00 · chose to wait')
  })

  it.each([
    ['considering', 'still considering'],
    ['bought', 'bought it'],
    ['dropped', 'decided against it'],
  ])('words %s as a choice, not a verdict', (decision, says) => {
    expect(memoryLine(memory({ decision }), money)).toContain(says)
  })

  it('says only what is known', () => {
    expect(memoryLine(memory({ amount: null, decision: null }), money)).toBe('Standing desk')
  })

  it('shows a price of nothing as a price', () => {
    expect(memoryLine(memory({ amount: 0, decision: null }), money)).toBe('Standing desk · $0.00')
  })

  it('shows a decision this version does not know as it came', () => {
    expect(memoryLine(memory({ decision: 'returned' }), money)).toContain('returned')
  })

  it('is just the fact, for a fact', () => {
    const trip = memory({ kind: 'fact', text: 'Trip to Lisbon in June', amount: null })
    expect(memoryLine(trip, money)).toBe('Trip to Lisbon in June')
  })
})

describe('memoryKind', () => {
  it('names the two kinds', () => {
    expect(memoryKind(memory())).toBe('Considered buying')
    expect(memoryKind(memory({ kind: 'fact' }))).toBe('Told the assistant')
  })
})

describe("the vocabulary, against the server's", () => {
  // `shared/ai_memory_vocab.json` is also read by the backend's
  // test_ai_memory.py, which holds it to `ai/memory.py`.
  it('has the kinds and decisions the server defines', () => {
    expect([...MEMORY_KINDS]).toEqual(shared.kinds)
    expect([...MEMORY_DECISIONS]).toEqual(shared.decisions)
  })

  it('words every decision', () => {
    // Each has words of its own: none is shown as the raw value.
    for (const decision of MEMORY_DECISIONS) {
      const line = memoryLine(memory({ decision }), money)
      expect(line.endsWith(` · ${decision}`)).toBe(false)
      expect(line.split(' · ')).toHaveLength(3)
    }
  })
})
