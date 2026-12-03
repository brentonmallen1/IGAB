/**
 * Which stored answer offers "Ask again", and with which question.
 *
 * Only the answer that ends the chat, to a question its asker wrote: a turn
 * that failed leaves the chat ending on an unanswered question, and asking
 * the answer before it again would resend the wrong one; and in a chat two
 * people share, one person's question is not the other's to ask again.
 * Pure, so each case is one line of test.
 */

interface Said {
  id: string
  role: string
  content: string
  user_id?: string | null
}

/** A question the person looking wrote, or one from before people were
 *  recorded on messages (no user_id), which in a one-person household is. */
export function isMine(message: Said, meId: string | undefined): boolean {
  return !message.user_id || !meId || message.user_id === meId
}

export function askAgainOf(
  messages: Said[],
  meId: string | undefined
): { answerId: string; question: string } | null {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant') return null
  const before = messages.slice(0, -1)
  const question = [...before].reverse().find((m) => m.role === 'user')
  if (!question || !isMine(question, meId)) return null
  return { answerId: last.id, question: question.content }
}
