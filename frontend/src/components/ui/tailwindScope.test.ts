import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildTailwind,
  isTailwindSource,
  SRC,
  sourceFiles,
  TAILWIND_SOURCES,
  utilityClasses,
} from '../../test-utils/tailwind'

/**
 * Tailwind's utilities are global classes. It generates one for any word it
 * finds in the folders it scans, comments included, so `.hidden`, `.table`
 * and `.visible` exist because a primitive's doc comment says "hidden". A
 * legacy component with `className="hidden"` would then be display:none, and
 * nothing in the diff that broke it would mention that component.
 *
 * So every class token written outside the scanned folders is handed to
 * Tailwind's own compiler, which says which of them it would draw. That
 * answer must be none.
 */

/** base.css's own helpers that share a Tailwind utility's name, each because
 *  both mean the same thing, so either one drawing the class is harmless. */
const SAME_MEANING: Record<string, string> = {
  'sr-only': 'visually hidden, identical declarations',
  'ms-auto': 'margin-inline-start: auto; base.css writes margin-left, the same in LTR',
  'flex-row':
    'base.css: a centred flex row with a gap; Tailwind adds only flex-direction: row, the default',
}

/** Every token that can end up in a class attribute: the string literals in
 *  `className=…`. Generous on purpose: a token that is not really a class
 *  costs nothing here. */
function classTokens(src: string): string[] {
  const tokens: string[] = []
  for (const m of src.matchAll(/className=(?:"([^"]*)"|\{([\s\S]*?)\}(?=[\s/>]))/g)) {
    if (m[1] !== undefined) {
      tokens.push(...m[1].split(/\s+/).filter(Boolean))
      continue
    }
    // Comments and a compared value (`kind === 'fixed'`) are not classes.
    const expr = (m[2] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ')
      .replace(/[!=]==?\s*(['"`])[^'"`]*\1/g, ' ')
    for (const s of expr.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) {
      const text = (s[1] ?? s[2] ?? s[3] ?? '').replace(/\$\{[^}]*\}/g, ' ')
      tokens.push(...text.split(/\s+/).filter(Boolean))
    }
  }
  return tokens
}

describe('Tailwind stays out of unmigrated code', () => {
  it('no class written outside a scanned folder is a Tailwind utility', async () => {
    const byToken = new Map<string, string>()
    for (const rel of sourceFiles().filter((f) => !isTailwindSource(f))) {
      for (const t of classTokens(readFileSync(join(SRC, rel), 'utf8'))) {
        if (!byToken.has(t)) byToken.set(t, rel)
      }
    }
    expect(TAILWIND_SOURCES).toContain('components/ui/')
    expect(byToken.size).toBeGreaterThan(1000) // the extraction found the app's classes

    const drawn = utilityClasses(await buildTailwind(byToken.keys())).filter(
      (cls) => !(cls in SAME_MEANING)
    )
    expect(
      drawn.map((cls) => `.${cls} — used in ${byToken.get(cls) ?? '(escaped name)'}`),
      'Rename the legacy class, or migrate the component'
    ).toEqual([])
  })
})
