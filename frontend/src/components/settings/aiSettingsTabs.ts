/**
 * System → AI, by what each part is for rather than what it is made of.
 *
 * One long column of settings read as a list of mechanisms — models, then
 * actions, then memory, then prompts — and a person looking for "how the
 * coach talks" had to know it lived under Memory. Each tab is one thing the
 * app does with AI, and says so in a sentence.
 */
export type AISettingsTab = 'connection' | 'assistant' | 'coach' | 'receipts' | 'activity'

export interface AISettingsTabDef {
  id: AISettingsTab
  label: string
  /** One line under the tabs: what this one is for. */
  blurb: string
}

export const AI_SETTINGS_TABS: AISettingsTabDef[] = [
  {
    id: 'connection',
    label: 'Connection & models',
    blurb: 'Your Ollama server, and which model does which job.',
  },
  {
    id: 'assistant',
    label: 'Assistant',
    blurb:
      'The chat beside every page: how it sounds, what it may change, what it keeps between chats, and the links it may read.',
  },
  {
    id: 'coach',
    label: 'Financial coach',
    blurb:
      'When someone is weighing a purchase: the figures, the ways it could work, and one good question at a time. It never decides for them.',
  },
  {
    id: 'receipts',
    label: 'Receipts & entry',
    blurb: 'Scanning receipts, typed entries and suggestions in the transaction editor.',
  },
  {
    id: 'activity',
    label: 'Activity',
    blurb: 'How long the record of what the AI did is kept.',
  },
]

const IDS = new Set<string>(AI_SETTINGS_TABS.map((t) => t.id))

/** A stored or linked tab id, or the first. */
export function resolveAITab(id: string | null | undefined): AISettingsTab {
  return id && IDS.has(id) ? (id as AISettingsTab) : 'connection'
}
