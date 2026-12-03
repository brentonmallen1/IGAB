/**
 * Which answers fold shut on their own, so the one being read has the room.
 *
 * Two moments: asking a new question folds every answer before it, and
 * opening a stored chat folds all but its last answer. Anything folded can
 * be opened again with a click; nothing here opens a card.
 *
 * Pure: messages in, ids out. The thread hands the ids to the store.
 */

interface Said {
  id: string
  role: string
}

/** Every answer so far: what a new question folds. */
export function answersBefore(messages: Said[]): string[] {
  return messages.filter((m) => m.role === 'assistant').map((m) => m.id)
}

/** Every answer but the last: what opening a stored chat folds. */
export function answersButLast(messages: Said[]): string[] {
  return answersBefore(messages).slice(0, -1)
}
