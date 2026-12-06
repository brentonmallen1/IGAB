/**
 * The assistant's permission settings, as the settings page lists them.
 *
 * Wording only. The kinds, the modes, their defaults and which combinations
 * let a change through unasked are all the server's (`ai/actions.py`): the
 * page shows the values it is served, and the caution follows the served
 * `chat_trust`, so nothing here can disagree with what will happen.
 */

import { ACTION_KIND_IDS, type ActionKindId } from '../../api/aiChat'

export const ACTIONS_ENABLED_KEY = 'ai_actions_enabled'

/** The settings key holding one kind's mode. */
export const actionSettingKey = (kind: ActionKindId) => `ai_action_${kind}`

/** What each kind is called on the settings page. A `Record` over the kinds,
 *  so one the server adds does not compile until it has a label. */
const KIND_WORDING: Record<ActionKindId, { label: string; desc: string }> = {
  move_money: {
    label: 'Move money between envelopes',
    desc: 'Including to and from Ready to Assign.',
  },
  set_assigned: {
    label: "Set an envelope's assigned amount",
    desc: 'To an exact figure for a month.',
  },
  cover_overspending: {
    label: 'Cover an overspent envelope',
    desc: 'With exactly what it is over by.',
  },
  add_wish: {
    label: 'Add to the wishlist',
    desc: 'With a cool-off, instead of buying now. It never touches the budget.',
  },
}

export interface ActionKind {
  /** The settings key holding this kind's mode. */
  key: string
  label: string
  desc: string
}

export const ACTION_KINDS: ActionKind[] = ACTION_KIND_IDS.map((kind) => ({
  key: actionSettingKey(kind),
  ...KIND_WORDING[kind],
}))

/** What each mode is called. A mode the server sends that is not listed here
 *  is shown by its own name rather than hidden. */
export const ACTION_MODE_LABELS: Record<string, string> = {
  ask: 'Ask every time',
  ask_once: 'Ask once per chat',
  always: 'Always allow',
  never: 'Never',
}
