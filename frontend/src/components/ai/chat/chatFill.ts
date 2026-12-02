/**
 * How full a chat is, for the meter.
 *
 * Every input is served: the model's own token count, the window it ran in,
 * and the share at which the chat counts as nearly full. This only divides
 * and picks words, so the panel cannot disagree with the server about when a
 * chat will be summarised.
 */

export type FillTone = 'ok' | 'warn'

export interface ChatFill {
  /** 0–100, whole. */
  percent: number
  tone: FillTone
  label: string
}

interface Measured {
  tokens: number | null | undefined
  window: number | null | undefined
}

/**
 * The reading to show: the answer that just arrived if it was measured,
 * otherwise what the stored conversation last recorded. Null when neither
 * was — a new chat has no meter, not an empty one.
 */
export function chatFill(input: {
  live: Measured | null
  stored: Measured | null
  nearlyFullAt: number | null | undefined
}): ChatFill | null {
  const source = [input.live, input.stored].find((m) => m && m.tokens && m.window)
  if (!source || !source.tokens || !source.window) return null
  const share = Math.min(1, source.tokens / source.window)
  const percent = Math.round(share * 100)
  const warn = input.nearlyFullAt != null && share >= input.nearlyFullAt
  return { percent, tone: warn ? 'warn' : 'ok', label: `${percent}% full` }
}
