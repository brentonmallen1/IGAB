import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The ratchet on hand-rolled controls (docs/design-system.md § Adoption).
 *
 * Before the primitives, a button was whatever its author styled: 830 raw
 * <button>s in 133 class families, hovering four different ways. Every file
 * that still draws a raw <button>, <input>, <select> or <textarea> is listed
 * in rawControls.baseline.json with its count. The count may only go down:
 *
 *   - a file over its count fails — use the primitive;
 *   - a file not listed may draw none;
 *   - a file under its count also fails, until the baseline is lowered, so
 *     the slack can never be spent again. Lower it with
 *       UPDATE_RAW_CONTROLS=1 npx vitest run src/components/ui/rawControls
 *     which only ever writes counts DOWN.
 *
 * Exempt: inputs no primitive replaces (file, hidden, range, color), and
 * components/ui itself, where the raw elements are supposed to be.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE_FILE = join(dirname(fileURLToPath(import.meta.url)), 'rawControls.baseline.json')
const EXEMPT_INPUT_TYPES = /\btype=["'](file|hidden|range|color)["']/

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return tsxFiles(path)
    if (!name.endsWith('.tsx') || /\.(test|stories)\.tsx$/.test(name)) return []
    return [path]
  })
}

/** The opening tag from `start`, through the `>` at brace depth zero — an
 *  attribute's arrow function (`onClick={() => a > b}`) does not end it. */
function openingTag(src: string, start: number): string {
  let depth = 0
  for (let i = start; i < src.length; i++) {
    const c = src[i]
    if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return src.slice(start, i + 1)
  }
  return src.slice(start)
}

/** Raw controls in one file's source. Exported for its own test. */
export function countRawControls(src: string): number {
  let n = 0
  for (const m of src.matchAll(/<(button|input|select|textarea)\b/g)) {
    if (m[1] === 'input' && EXEMPT_INPUT_TYPES.test(openingTag(src, m.index))) continue
    n++
  }
  return n
}

function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const file of tsxFiles(SRC)) {
    const rel = relative(SRC, file).split('\\').join('/')
    if (rel.startsWith('components/ui/')) continue
    const n = countRawControls(readFileSync(file, 'utf8'))
    if (n > 0) counts[rel] = n
  }
  return counts
}

describe('countRawControls', () => {
  it('counts each kind, and not the exempt inputs', () => {
    const src = `
      <button onClick={() => a > b}>x</button>
      <input value={v} />
      <input type="file" accept="image/*" />
      <input
        type="hidden"
        name="x"
      />
      <select><option /></select>
      <textarea />
      <Button>not raw</Button>`
    expect(countRawControls(src)).toBe(4)
  })
})

describe('raw controls outside components/ui', () => {
  const baseline: Record<string, number> = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'))
  const counts = currentCounts()

  if (process.env.UPDATE_RAW_CONTROLS) {
    const lowered: Record<string, number> = {}
    for (const [file, was] of Object.entries(baseline)) {
      const now = counts[file] ?? 0
      if (now > 0) lowered[file] = Math.min(was, now)
    }
    const sorted = Object.fromEntries(
      Object.entries(lowered).sort(([a], [b]) => a.localeCompare(b))
    )
    writeFileSync(BASELINE_FILE, JSON.stringify(sorted, null, 2) + '\n')
  }

  it('no file draws more than it did', () => {
    const over = Object.entries(counts)
      .filter(([file, n]) => n > (baseline[file] ?? 0))
      .map(([file, n]) => `${file}: ${n} raw controls, baseline ${baseline[file] ?? 0}`)
    expect(over, 'Use the components/ui primitive (docs/design-system.md)').toEqual([])
  })

  it('the baseline is as low as the code (lower it when a migration lands)', () => {
    const slack = Object.entries(baseline)
      .filter(([file, was]) => (counts[file] ?? 0) < was)
      .map(([file, was]) => `${file}: baseline ${was}, now ${counts[file] ?? 0}`)
    expect(slack, 'Run with UPDATE_RAW_CONTROLS=1 to write the lower counts').toEqual([])
  })
})
