/**
 * Whose chat, and whose question.
 *
 * The chat log is the household's: anyone on the budget can open and continue
 * anyone's chat. So a name is shown wherever something was written by someone
 * other than the person looking, and nowhere else — in a household of one
 * nothing changes.
 *
 * The server supplies the name (`ai/people.py` decides what to call someone);
 * the only thing decided here is whether it is you, which only the client
 * knows.
 */

interface Written {
  user_id: string | null
  user_name: string | null
}

/** The writer's name when it was somebody else, otherwise null. Null too
 *  before we know who is signed in: a name flashing on your own messages
 *  while that loads would be worse than a beat without one. */
export function someoneElse(written: Written, meId: string | null | undefined): string | null {
  if (!meId || !written.user_id || written.user_id === meId) return null
  return written.user_name ?? 'Someone else'
}

/** The label over a question. */
export function askerLabel(written: Written, meId: string | null | undefined): string {
  return someoneElse(written, meId) ?? 'You'
}
