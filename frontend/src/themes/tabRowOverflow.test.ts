import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { rulesWithContext, stripComments } from '../test-utils/cssRules'

/**
 * A page never gives a `Tabs` row its own overflow.
 *
 * `Tabs` scrolls in a wrapper, because the selected tab sits one pixel into
 * the row's border. Reports and the Guide also set `overflow-x: auto` on the
 * row itself, which makes `overflow-y` auto too, and that one pixel then drew a vertical
 * scrollbar: a thick grey bar after the last tab. jsdom has no layout, so
 * this reads the sources.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
const read = (f: string) => readFileSync(join(SRC, f), 'utf8')

/** The classes pages pass to `<Tabs>`, which land on the row. */
const rowClasses = files
  .filter((f) => f.endsWith('.tsx'))
  .flatMap((f) => [...read(f).matchAll(/<Tabs\b[^<]*?className="([^"]*)"/g)])
  .flatMap((m) => m[1].split(/\s+/))

it('finds the classes pages give a tab row', () => {
  expect(rowClasses).toContain('ai-tabs')
})

it('leaves the scrolling of a tab row to Tabs', () => {
  const inSheets = files
    .filter((f) => f.endsWith('.css'))
    .flatMap((f) => rulesWithContext(stripComments(read(f))))
    .filter((r) => /(^|[;\s])overflow(-[xy])?:/.test(r.body))
    .flatMap((r) => r.selector.match(/\.[\w-]+/g) ?? [])
    .map((c) => c.slice(1))
  const offenders = rowClasses.filter((c) => inSheets.includes(c) || c.includes('overflow-'))
  expect(offenders).toEqual([])
})
