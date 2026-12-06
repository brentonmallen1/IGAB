/**
 * The notes toolbar's four buttons, as text edits: each puts Markdown syntax
 * around (or before) what is selected and says where the selection goes
 * after. Pure, so every case is a one-line test; `NotesEditor` only reads the
 * selection from the textarea and puts the answer back.
 */

export type MarkdownSyntax = 'bold' | 'italic' | 'list' | 'link'

export interface Edited {
  text: string
  /** The selection afterwards: the words, or the placeholder to type over. */
  start: number
  end: number
}

const WRAP = { bold: '**', italic: '_' } as const
const PLACEHOLDER = { bold: 'bold', italic: 'italic', link: 'link text' } as const
const URL_PLACEHOLDER = 'https://'

/** Wrap the selection in `mark`, or unwrap it when it is already wrapped. */
function wrap(text: string, start: number, end: number, kind: 'bold' | 'italic'): Edited {
  const mark = WRAP[kind]
  const before = text.slice(0, start)
  const after = text.slice(end)
  if (before.endsWith(mark) && after.startsWith(mark)) {
    return {
      text: before.slice(0, -mark.length) + text.slice(start, end) + after.slice(mark.length),
      start: start - mark.length,
      end: end - mark.length,
    }
  }
  const words = text.slice(start, end) || PLACEHOLDER[kind]
  return {
    text: `${before}${mark}${words}${mark}${after}`,
    start: start + mark.length,
    end: start + mark.length + words.length,
  }
}

/** "- " before every line the selection touches. */
function list(text: string, start: number, end: number): Edited {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1
  const lineEnd = text.indexOf('\n', end)
  const stop = lineEnd === -1 ? text.length : lineEnd
  const lines = text.slice(lineStart, stop).split('\n')
  const listed = lines.map((l) => (l.startsWith('- ') ? l : `- ${l}`)).join('\n')
  return {
    text: text.slice(0, lineStart) + listed + text.slice(stop),
    start: lineStart,
    end: lineStart + listed.length,
  }
}

/** "[words](https://)", the address selected so it can be pasted over. */
function link(text: string, start: number, end: number): Edited {
  const words = text.slice(start, end) || PLACEHOLDER.link
  const inserted = `[${words}](${URL_PLACEHOLDER})`
  const urlAt = start + words.length + 3
  return {
    text: text.slice(0, start) + inserted + text.slice(end),
    start: urlAt,
    end: urlAt + URL_PLACEHOLDER.length,
  }
}

export function applySyntax(
  text: string,
  start: number,
  end: number,
  kind: MarkdownSyntax
): Edited {
  if (kind === 'list') return list(text, start, end)
  if (kind === 'link') return link(text, start, end)
  return wrap(text, start, end, kind)
}
