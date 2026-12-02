/**
 * The assistant's permission settings, as the settings page lists them.
 *
 * The kinds and modes are the server's (`ai/actions.py`); a value it does not
 * know is refused there. This is the wording, and which combinations deserve
 * a warning — presentational, and the only copy of either.
 */

export const ACTIONS_ENABLED_KEY = 'ai_actions_enabled'

export interface ActionKind {
  /** The settings key holding this kind's mode. */
  key: string
  label: string
  desc: string
}

export const ACTION_KINDS: ActionKind[] = [
  {
    key: 'ai_action_move_money',
    label: 'Move money between envelopes',
    desc: 'Including to and from Ready to Assign.',
  },
  {
    key: 'ai_action_set_assigned',
    label: "Set an envelope's assigned amount",
    desc: 'To an exact figure for a month.',
  },
  {
    key: 'ai_action_cover_overspending',
    label: 'Cover an overspent envelope',
    desc: 'With exactly what it is over by.',
  },
]

export const ACTION_MODES = [
  { value: 'ask', label: 'Ask every time' },
  { value: 'ask_once', label: 'Ask once per chat' },
  { value: 'always', label: 'Always allow' },
  { value: 'never', label: 'Never' },
] as const

export const DEFAULT_ACTION_MODE = 'ask'

/** A stored mode, or the default for a kind nobody has set. */
export function actionMode(stored: string | undefined): string {
  return ACTION_MODES.some((m) => m.value === stored) ? (stored as string) : DEFAULT_ACTION_MODE
}

/**
 * Whether any kind can now change the budget with no confirmation in front of
 * it. Both "always" and "ask once per chat" can: the second stops asking after
 * the first yes.
 */
export function appliesUnasked(modes: string[]): boolean {
  return modes.some((m) => m === 'always' || m === 'ask_once')
}
