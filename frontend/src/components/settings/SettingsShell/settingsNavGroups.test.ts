import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rulesWithContext, stripComments } from '../../../test-utils/cssRules'

/**
 * On a desktop a group's label is a heading, not one more section.
 *
 * Label and sections were one flush column of text at one indent, and the
 * label read as a page that would not open. A rule above each later group
 * and a step of indent under the label are what say otherwise. Looked at in
 * headless Chrome, light and dark; this pins the rules that draw it, and
 * that a phone — where each group is already a card — gets neither.
 */
const css = stripComments(readFileSync(resolve(__dirname, 'SettingsShell.css'), 'utf8'))
const rules = rulesWithContext(css)
const body = (selector: string, media: string) =>
  rules.find((r) => r.selector.trim() === selector && r.atRules.some((a) => a.includes(media)))
    ?.body ?? ''

const LATER_GROUP = '.settings-nav__group + .settings-nav__group'
const SECTION = '.settings-nav__group .settings-nav__link'

describe('the settings section list on a desktop', () => {
  it('rules off each group after the first, with room above its label', () => {
    const group = body(LATER_GROUP, 'min-width: 769px')
    expect(group).toMatch(/border-top:\s*1px solid var\(--edge\)/)
    expect(group).toMatch(/padding-top:\s*var\(--spacing-md\)/)
  })

  it('sets the sections a step in from the label that names them', () => {
    expect(body(SECTION, 'min-width: 769px')).toMatch(/margin-left:\s*var\(--spacing-sm\)/)
  })

  it('does neither outside that width', () => {
    const unscoped = rules.filter(
      (r) =>
        [LATER_GROUP, SECTION].includes(r.selector.trim()) &&
        !r.atRules.some((a) => a.includes('min-width: 769px'))
    )
    expect(unscoped.filter((r) => /margin-left|border-top|padding-top/.test(r.body))).toEqual([])
  })
})
