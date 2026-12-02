/**
 * The short lines an answer card says about itself.
 *
 * Pure, so each wording rule is a one-line test and the card that is still
 * arriving and the one read back from the server cannot drift apart: both
 * call these with the same facts.
 */

interface ToolFacts {
  resolved_arguments?: unknown
  error?: string | null
}

/** "6 seconds", "1 second", "under a second". */
export function seconds(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 1) return 'under a second'
  return s === 1 ? '1 second' : `${s} seconds`
}

/**
 * The reasoning row. `live` is while reasoning is still arriving. A stored
 * answer from before the time was kept has reasoning but no figure, and says
 * so without inventing one.
 */
export function thinkingLabel(ms: number | null, live: boolean): string {
  if (live) return 'Thinking…'
  return ms === null ? 'Its thinking' : `Thought for ${seconds(ms)}`
}

/** Whether a lookup has been announced and has not come back yet. A failed
 *  one has come back. The card and its labels both ask here: they each had
 *  their own test, and the card's counted a failed lookup as still out. */
export function lookupOut(tools: ToolFacts[]): boolean {
  return tools.some((t) => !t.resolved_arguments && !t.error)
}

const failures = (tools: ToolFacts[]) => tools.filter((t) => t.error).length

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * The lookups row. The count alone reads as reassurance; what matters is
 * whether one of them failed, so that is in the summary, not three clicks in.
 */
export function lookupsLabel(tools: ToolFacts[], live: boolean): string {
  if (live && lookupOut(tools)) return 'Checking your budget…'
  const failed = failures(tools)
  return `Checked your budget ${count(tools.length, 'time', 'times')}${failed > 0 ? ` — ${failed} didn't work` : ''}`
}

/**
 * The one row a phone shows in place of the two above, where a row is 44px
 * and two of them push the answer off the first screen.
 */
export function provenanceLabel(facts: {
  hasThinking: boolean
  thinkingMs: number | null
  tools: ToolFacts[]
  /** Reasoning is arriving right now — the same flag thinkingLabel takes. */
  live: boolean
}): string {
  const parts: string[] = []
  if (facts.hasThinking) {
    // `live` alone, as in thinkingLabel: after a lookup the model reasons
    // again, and the time so far is not an answer to "is it still thinking".
    if (facts.live) parts.push('thinking…')
    else parts.push(facts.thinkingMs === null ? 'thought' : `thought ${seconds(facts.thinkingMs)}`)
  }
  if (facts.tools.length > 0) {
    const failed = failures(facts.tools)
    parts.push(
      `${count(facts.tools.length, 'lookup', 'lookups')}${failed > 0 ? `, ${failed} failed` : ''}`
    )
  }
  return `How it got this: ${parts.join(', ')}`
}

const SUMMARY_MAX = 120

/**
 * What a collapsed card shows: the answer's first sentence, as plain text.
 *
 * Splits on a full stop only when whitespace or the end follows, so the stop
 * inside "$84.20" does not end the sentence there.
 */
export function answerSummary(markdown: string): string {
  const line = markdown
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^(```|---|\|[-:| ]+\|?$)/.test(l))
  if (!line) return ''
  const plain = line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^([-*+]|\d+\.)\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|[*_`~])/g, '')
    .trim()
  const sentence = /^(.+?[.!?])(?=\s|$)/.exec(plain)?.[1] ?? plain
  return sentence.length > SUMMARY_MAX
    ? `${sentence.slice(0, SUMMARY_MAX - 1).trimEnd()}…`
    : sentence
}
