/**
 * The panel's standing promise about what the assistant can do.
 *
 * One string, because it is shown in two places — under the composer on a
 * desktop, in the options sheet on a phone — and it is a trust property: two
 * copies would be free to say different things about whether money can move.
 */
export const STANDING_NOTE = "Reads your budget and suggests. It can't move money."

/**
 * What happens when a chat fills up. Said on the meter, in the phone's
 * options and in the nearly-full notice — and true because the server does it
 * (`plan_turn` in `ai/history.py`), so it is worded once.
 */
export const AUTO_SUMMARY_NOTE = 'Older messages are summarised automatically when it fills up.'

/** What a chat is called before it has a question in it. */
export const NEW_CHAT = 'New chat'
