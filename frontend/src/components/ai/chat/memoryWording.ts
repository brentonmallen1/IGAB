import type { ChatMemory, MemoryDecision } from '../../../api/aiChat'

/**
 * What a kept memory says, on the answer that kept it and in the Memory tab.
 *
 * Pure, and one place: the two could otherwise word the same memory two
 * ways. The kinds and decisions are the server's (`ai/memory.py`); a value
 * it adds later is shown as it came rather than hidden.
 */

const DECISIONS: Record<MemoryDecision, string> = {
  considering: 'still considering',
  waiting: 'chose to wait',
  bought: 'bought it',
  dropped: 'decided against it',
}

/** The memory as one line: the thing or the fact, and what is known of it. */
export function memoryLine(memory: ChatMemory, money: (amount: number) => string): string {
  if (memory.kind !== 'item') return memory.text
  const parts = [memory.text]
  if (memory.amount !== null) parts.push(money(memory.amount))
  if (memory.decision) {
    // A decision a newer server sends is shown as it came, not hidden.
    parts.push((DECISIONS as Record<string, string>)[memory.decision] ?? memory.decision)
  }
  return parts.join(' · ')
}

/** What kind of memory it is, for a label beside it. */
export function memoryKind(memory: ChatMemory): string {
  return memory.kind === 'item' ? 'Considered buying' : 'Told the assistant'
}
