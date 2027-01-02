import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SRC, TAILWIND_SOURCES } from '../../test-utils/tailwind'

/**
 * The wishlist is rebuilt on the design system from the first line, so it is
 * held to it from the first line. The old one wrote its own stylesheet, its
 * own colours and its own sizes, and the redesign exists partly because
 * nothing stopped that.
 *
 * Every file in these folders styles itself only through the ui primitives
 * and the token utilities: no stylesheet, no inline style, no hex colour, no
 * arbitrary value (`w-[13px]`, which is a hard-coded size by another name),
 * and no reaching past the surfaces for a raw `--bg-*` variable.
 */
// The Wishlist report too: rebuilt with the wishlist, held to the same.
// Its chart's colours are recharts props naming the chart tokens. Property
// values were built on the design system from their first line as well, and
// so was the Dispensable report.
const FOLDERS = [
  'components/wishlist',
  'pages/WishlistPage',
  'components/reports/wishlist',
  'components/reports/dispensable',
  'components/reports/shared',
  'components/assets/property',
  'components/settings/PropertyValuesPanel',
]

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
  })
}

/** What a file says once its comments are gone: this file's own doc comment
 *  names every forbidden thing, and prose about one is not a use of one. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
}

const RULES: [string, RegExp][] = [
  ['imports a stylesheet', /import\s+['"][^'"]+\.css['"]/],
  ['sets an inline style', /\bstyle=\{/],
  ['writes a hex colour', /#[0-9a-fA-F]{3,8}\b/],
  ['uses an arbitrary Tailwind value', /\b[\w:-]+-\[[^\]]*\]/],
  ['reads a raw --bg-* variable', /var\(--bg-/],
]

describe('the rebuilt areas style themselves only through the design system', () => {
  const all = FOLDERS.flatMap((f) => files(join(SRC, f))).map((p) => relative(SRC, p))

  it('scans every folder, and Tailwind does too', () => {
    for (const f of FOLDERS) expect(all.some((p) => p.startsWith(`${f}/`))).toBe(true)
    for (const f of FOLDERS) expect(TAILWIND_SOURCES).toContain(`${f}/`)
  })

  it('has no stylesheet of its own', () => {
    expect(all.filter((f) => f.endsWith('.css'))).toEqual([])
  })

  it.each(RULES)('no file %s', (_what, pattern) => {
    const offenders = all
      .filter((f) => /\.tsx?$/.test(f) && f !== 'components/wishlist/wishlistStyling.test.ts')
      .filter((f) => pattern.test(code(readFileSync(join(SRC, f), 'utf8'))))
    expect(offenders).toEqual([])
  })
})
