/**
 * How full a chat is, for the meter.
 *
 * The server measures the reading and decides whether it is nearly full —
 * that verdict is also what makes it summarise on the next turn
 * (`ai/history.py`). This picks which reading to show and the words for it,
 * and holds no threshold of its own.
 */

export type FillTone = 'ok' | 'warn'

export interface ChatFill {
  /** 0–100, whole. */
  percent: number
  tone: FillTone
  label: string
}

/** A served reading: the share of the window in use, and the verdict. */
export interface FillReading {
  fill: number | null
  nearlyFull: boolean
}

/**
 * The reading to show: the answer that just arrived if it was measured,
 * otherwise what the stored conversation last recorded. Null when neither
 * was — a new chat has no meter, not an empty one.
 */
export function chatFill(input: {
  live: FillReading | null
  stored: FillReading | null
}): ChatFill | null {
  const source = [input.live, input.stored].find((r) => r && r.fill !== null)
  if (!source || source.fill === null) return null
  const percent = Math.round(source.fill * 100)
  return { percent, tone: source.nearlyFull ? 'warn' : 'ok', label: `${percent}% full` }
}
