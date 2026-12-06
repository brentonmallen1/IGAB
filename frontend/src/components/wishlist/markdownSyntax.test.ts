import { describe, expect, it } from 'vitest'
import { applySyntax } from './markdownSyntax'

/** What each notes toolbar button does to the text and the selection. */

function apply(marked: string, kind: Parameters<typeof applySyntax>[3]) {
  // `[` and `]` in the input mark the selection; the same in the output.
  const start = marked.indexOf('[')
  const end = marked.indexOf(']') - 1
  const text = marked.replace('[', '').replace(']', '')
  const out = applySyntax(text, start, end, kind)
  return (
    out.text.slice(0, out.start) +
    '[' +
    out.text.slice(out.start, out.end) +
    ']' +
    out.text.slice(out.end)
  )
}

describe('bold and italic', () => {
  it('wrap the selection, keeping it selected', () => {
    expect(apply('Carbon [not] aluminium', 'bold')).toBe('Carbon **[not]** aluminium')
    expect(apply('Carbon [not] aluminium', 'italic')).toBe('Carbon _[not]_ aluminium')
  })

  it('with nothing selected, leave a word to type over', () => {
    expect(apply('Flick locks []', 'bold')).toBe('Flick locks **[bold]**')
  })

  it('unwrap what is already wrapped, rather than doubling it', () => {
    expect(apply('Carbon **[not]** aluminium', 'bold')).toBe('Carbon [not] aluminium')
  })
})

describe('list', () => {
  it('starts every line the selection touches with a dash', () => {
    expect(apply('Look for:\nCar[bon\nFlick] locks', 'list')).toBe(
      'Look for:\n[- Carbon\n- Flick locks]'
    )
  })

  it('leaves a line that is already an item alone', () => {
    expect(apply('- Carbon\nFl[]ick', 'list')).toBe('- Carbon\n[- Flick]')
  })
})

describe('link', () => {
  it('makes the words a link and selects the address to paste over', () => {
    // The output's own brackets are Markdown's; the selection is the address.
    expect(apply('See the [pole review] first', 'link')).toBe(
      'See the [pole review]([https://]) first'
    )
  })

  it('with nothing selected, gives words to type over too', () => {
    expect(apply('Compare: []', 'link')).toBe('Compare: [link text]([https://])')
  })
})
