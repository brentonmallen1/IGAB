/**
 * The panel's standing promise about what the assistant can do.
 *
 * One home, because it is shown in two places — under the composer on a
 * desktop, in the options sheet on a phone — and it is a trust property: two
 * copies would be free to say different things about whether money can move.
 */
export type ChatTrust = 'none' | 'confirm' | 'unasked'

const NOTES: Record<ChatTrust, string> = {
  none: "Reads your budget and suggests. It can't move money or add to the wishlist.",
  confirm: 'Reads your budget. It can propose changes; nothing happens until you confirm.',
  unasked: 'Reads your budget and can make some changes without asking. See System → AI.',
}

/** Said when the server has not said: no promise either way. */
const UNKNOWN = 'Reads your budget and suggests.'

/**
 * The line for how much the assistant may do, which the server works out from
 * the action settings (`ai.actions.trust`).
 *
 * Until the server has said — the first paint, a status request that failed,
 * a value from a newer server — the line promises nothing. "It can't move
 * money" is the *reassuring* claim, not the cautious one, and it must never
 * be on screen while a setting lets money move.
 */
export function standingNote(trust: ChatTrust | string | null | undefined): string {
  return NOTES[trust as ChatTrust] ?? UNKNOWN
}

/**
 * What happens when a chat fills up. Said on the meter, in the phone's
 * options and in the nearly-full notice — and true because the server does it
 * (`plan_turn` in `ai/history.py`), so it is worded once.
 */
export const AUTO_SUMMARY_NOTE = 'Older messages are summarised automatically when it fills up.'

/** What a chat is called before it has a question in it. */
export const NEW_CHAT = 'New chat'
