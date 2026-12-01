import type { OllamaModel } from '../../../api/ai'

/**
 * Which model a chat runs on, and what the picker offers.
 *
 * The server decides the model (conversation's own → the assistant's
 * default); this only composes what it served for display, and works out
 * whether there is a choice the server has not been told yet.
 */

/** What the picker shows as selected. */
export function effectiveModel(input: {
  /** Picked in the panel, not sent yet. */
  tabModel: string | null | undefined
  /** What the stored conversation uses, when it chose. */
  conversationModel: string | null | undefined
  /** The assistant's default, from AI status. */
  defaultModel: string | null | undefined
}): string | null {
  return input.tabModel ?? input.conversationModel ?? input.defaultModel ?? null
}

/**
 * The model to put on the next message, or null to send none.
 *
 * Only a real change is sent: repeating the conversation's own model would be
 * harmless, but sending the *default* for a chat that never chose would pin
 * it, and it would stop following the default from then on.
 */
export function modelToSend(input: {
  tabModel: string | null | undefined
  conversationModel: string | null | undefined
}): string | null {
  if (!input.tabModel || input.tabModel === input.conversationModel) return null
  return input.tabModel
}

export interface ModelOption {
  value: string
  label: string
}

/**
 * The picker's options. A model that reports it cannot call tools says so in
 * its label, before it is picked; one that reports nothing is not accused.
 * The current model is always offered, even when the installed list could not
 * be read, so the select never shows a blank.
 */
export function modelOptions(
  models: OllamaModel[] | undefined,
  current: string | null
): ModelOption[] {
  const options = (models ?? []).map((m) => ({
    value: m.name,
    label:
      m.capabilities.length > 0 && !m.capabilities.includes('tools')
        ? `${m.name} (can't look things up)`
        : m.name,
  }))
  if (current && !options.some((o) => o.value === current)) {
    options.unshift({ value: current, label: current })
  }
  return options
}
