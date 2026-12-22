import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rulesWithContext, stripComments } from '../../../test-utils/cssRules'

/**
 * Every table wearing the backups styles keeps its action cells as cells.
 *
 * `display: flex` on the <td> took it out of the row: on a row made tall by a
 * wrapped file name the cell stayed short, its rule sat out of line with its
 * neighbours', and its buttons hung at the top. The budget snapshots table set
 * it from a second class in its own stylesheet, so this reads every class any
 * action cell wears, in every settings stylesheet. Measured in headless
 * Chrome; jsdom has no layout, so this pins the rules.
 */
const settings = resolve(__dirname, '..')
const read = (pattern: string) =>
  globSync(pattern, { cwd: settings }).map((f) => readFileSync(resolve(settings, f), 'utf8'))
const rules = read('**/*.css').flatMap((css) => rulesWithContext(stripComments(css)))
const bodyOf = (cls: string) =>
  rules
    .filter((r) => new RegExp(`\\.${cls}(?![\\w-])`).test(r.selector))
    .map((r) => r.body)
    .join('\n')

describe('the backups table', () => {
  it('never turns an action cell into a flex box, whichever class says so', () => {
    const cells = read('**/*Panel.tsx').flatMap((src) =>
      [...src.matchAll(/<td className="([^"]*\bbkp-table__action\b[^"]*)"/g)].map((m) => m[1])
    )
    // Backups and Snapshots have two each, API keys one.
    expect(cells.length).toBeGreaterThanOrEqual(5)
    for (const cls of new Set(cells.flatMap((c) => c.split(/\s+/)))) {
      expect(bodyOf(cls), cls).not.toMatch(/display\s*:/)
    }
  })

  it('centres every cell on a tall row', () => {
    const td = rules.find((r) => r.selector.trim() === '.bkp-table td')?.body ?? ''
    expect(td).toMatch(/vertical-align:\s*middle/)
  })

  it('splits a typed name anywhere, but a generated file name only at its parts', () => {
    expect(bodyOf('bkp-table__name')).toMatch(/overflow-wrap:\s*anywhere/)
    expect(bodyOf('bkp-table__file')).toMatch(/overflow-wrap:\s*break-word/)
  })
})
