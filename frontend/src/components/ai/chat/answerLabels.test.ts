import { describe, expect, it } from 'vitest'
import {
  answerSummary,
  lookupOut,
  lookupsLabel,
  provenanceLabel,
  seconds,
  thinkingLabel,
} from './answerLabels'

const done = { resolved_arguments: {} }
const failed = { resolved_arguments: {}, error: 'boom' }
const pending = {}

describe('seconds', () => {
  it.each([
    [0, 'under a second'],
    [499, 'under a second'],
    [500, '1 second'],
    [1400, '1 second'],
    [6200, '6 seconds'],
    [95_000, '95 seconds'],
  ])('%i ms reads "%s"', (ms, text) => {
    expect(seconds(ms)).toBe(text)
  })
})

describe('thinkingLabel', () => {
  it('says how long once it is over', () => {
    expect(thinkingLabel(6200, false)).toBe('Thought for 6 seconds')
  })
  it('says it is still going while reasoning arrives', () => {
    expect(thinkingLabel(null, true)).toBe('Thinking…')
    // A second round of reasoning after a lookup: the earlier total is not
    // the answer to "is it still thinking".
    expect(thinkingLabel(4000, true)).toBe('Thinking…')
  })
  it('does not invent a time for an answer stored without one', () => {
    expect(thinkingLabel(null, false)).toBe('Its thinking')
  })
})

describe('lookupsLabel', () => {
  it('counts, in the singular and the plural', () => {
    expect(lookupsLabel([done], false)).toBe('Checked your budget 1 time')
    expect(lookupsLabel([done, done, done], false)).toBe('Checked your budget 3 times')
  })
  it('says when one failed, in the summary', () => {
    expect(lookupsLabel([done, failed], false)).toBe("Checked your budget 2 times — 1 didn't work")
  })
  it('says a lookup is still out while the answer arrives', () => {
    expect(lookupsLabel([done, pending], true)).toBe('Checking your budget…')
  })
  it('is not "checking" once every lookup is back, even mid-answer', () => {
    expect(lookupsLabel([done, done], true)).toBe('Checked your budget 2 times')
  })
  it('never says "checking" for a stored answer', () => {
    expect(lookupsLabel([pending], false)).toBe('Checked your budget 1 time')
  })
})

describe('lookupOut', () => {
  it('is a lookup announced and not yet back', () => {
    expect(lookupOut([done, pending])).toBe(true)
    expect(lookupOut([done, done])).toBe(false)
    expect(lookupOut([])).toBe(false)
  })
  it('does not count one that came back failed', () => {
    expect(lookupOut([{ error: 'boom' }])).toBe(false)
  })
})

describe('provenanceLabel', () => {
  it('joins both parts', () => {
    expect(
      provenanceLabel({
        hasThinking: true,
        thinkingMs: 6000,
        tools: [done, done, done],
        live: false,
      })
    ).toBe('How it got this: thought 6 seconds, 3 lookups')
  })
  it('is one part when there is one', () => {
    expect(
      provenanceLabel({ hasThinking: false, thinkingMs: null, tools: [done], live: false })
    ).toBe('How it got this: 1 lookup')
    expect(provenanceLabel({ hasThinking: true, thinkingMs: null, tools: [], live: false })).toBe(
      'How it got this: thought'
    )
  })
  it('says a failure', () => {
    expect(
      provenanceLabel({ hasThinking: false, thinkingMs: null, tools: [done, failed], live: false })
    ).toBe('How it got this: 2 lookups, 1 failed')
  })
  it('says it is still thinking on a second round, as the desktop row does', () => {
    // After a lookup the model reasons again. The phone said "thought 4
    // seconds" here while the desktop row said "Thinking…".
    const facts = { hasThinking: true, thinkingMs: 4000, tools: [done], live: true }
    expect(provenanceLabel(facts)).toBe('How it got this: thinking…, 1 lookup')
    expect(thinkingLabel(facts.thinkingMs, facts.live)).toBe('Thinking…')
  })
  it('says it is still thinking', () => {
    expect(provenanceLabel({ hasThinking: true, thinkingMs: null, tools: [], live: true })).toBe(
      'How it got this: thinking…'
    )
  })
})

describe('answerSummary', () => {
  it('is the first sentence', () => {
    expect(answerSummary('Groceries is over. You spent more than assigned.')).toBe(
      'Groceries is over.'
    )
  })
  it('does not end a sentence inside an amount', () => {
    expect(answerSummary('Groceries is `$84.20` over for November. Three shops did it.')).toBe(
      'Groceries is $84.20 over for November.'
    )
  })
  it('strips the markdown a heading, list or emphasis carries', () => {
    expect(answerSummary('## Summary')).toBe('Summary')
    expect(answerSummary('- **Corner Grocer**, Nov 3')).toBe('Corner Grocer, Nov 3')
    expect(answerSummary('See [the report](https://example.com) for more.')).toBe(
      'See the report for more.'
    )
  })
  it('skips blank lines, rules and table scaffolding', () => {
    expect(answerSummary('\n\n---\nNo. October was under.')).toBe('No.')
  })
  it('cuts a sentence that never ends', () => {
    const long = 'word '.repeat(60)
    const out = answerSummary(long)
    expect(out.length).toBeLessThanOrEqual(120)
    expect(out.endsWith('…')).toBe(true)
  })
  it('is empty for an empty answer', () => {
    expect(answerSummary('')).toBe('')
    expect(answerSummary('   \n  ')).toBe('')
  })
})
