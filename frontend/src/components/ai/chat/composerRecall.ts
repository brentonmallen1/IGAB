/**
 * Flipping back through what you asked, as a shell does: the up arrow fills
 * the composer with your previous question, again for the one before, and
 * the down arrow comes back toward an empty box.
 *
 * Pure, so each step is a one-line test; the composer supplies the questions
 * and the caret, and keeps `at` between key presses.
 */

/** Where in `sent` the composer is showing, or null when it is not recalling. */
export type RecallAt = number | null

export interface Recalled {
  at: RecallAt
  text: string
}

/**
 * The next step through `sent` (oldest first), or null when the key should
 * do what it normally does. Down past the newest question empties the box.
 */
export function recall(sent: string[], at: RecallAt, direction: 'up' | 'down'): Recalled | null {
  if (direction === 'up') {
    if (sent.length === 0) return null
    const next = at === null ? sent.length - 1 : Math.max(0, at - 1)
    return { at: next, text: sent[next] }
  }
  if (at === null) return null
  if (at >= sent.length - 1) return { at: null, text: '' }
  return { at: at + 1, text: sent[at + 1] }
}

/**
 * Whether an arrow key is a step through past questions rather than a move
 * of the caret: only when the box is empty or still shows a recalled
 * question untouched — never over something being typed — and only from
 * the first line going up or the last going down, so a question of several
 * lines can still be walked with the arrows.
 */
export function isRecallKey({
  direction,
  draft,
  recalled,
  caretStart,
  caretEnd,
}: {
  direction: 'up' | 'down'
  draft: string
  /** The question showing, when the box is recalling one. */
  recalled: string | null
  caretStart: number
  caretEnd: number
}): boolean {
  if (draft !== '' && draft !== recalled) return false
  if (direction === 'up') return !draft.slice(0, caretStart).includes('\n')
  return recalled !== null && !draft.slice(caretEnd).includes('\n')
}

/** Your questions in this chat, oldest first, without repeats in a row. */
export function askedBefore(
  messages: { role: string; content: string; user_id?: string | null }[],
  meId: string | undefined,
  pending: string
): string[] {
  const asked = messages
    .filter((m) => m.role === 'user' && (!m.user_id || !meId || m.user_id === meId))
    .map((m) => m.content)
  if (pending && asked[asked.length - 1] !== pending) asked.push(pending)
  return asked.filter((q, i) => q.trim() !== '' && q !== asked[i - 1])
}
