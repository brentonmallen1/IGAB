import { compile } from '@tailwindcss/node'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Tailwind, as the tests see it: the folders it scans and its own compiler.
 * The folder list is read from tailwind.css's `@source` lines — the list a
 * migration extends, kept once.
 */
export const SRC = join(dirname(fileURLToPath(import.meta.url)), '..')
const THEMES = join(SRC, 'themes')
const TAILWIND_CSS = readFileSync(join(THEMES, 'tailwind.css'), 'utf8')

/** `components/ui/` and every folder a migration has added, relative to src. */
export const TAILWIND_SOURCES = [...TAILWIND_CSS.matchAll(/^@source\s+"([^"]+)"/gm)].map(
  (m) => relative(SRC, join(THEMES, m[1])).split('\\').join('/') + '/'
)

/** The CSS Tailwind generates for these class candidates. */
export async function buildTailwind(candidates: Iterable<string>): Promise<string> {
  const compiler = await compile(TAILWIND_CSS, { base: THEMES, onDependency: () => {} })
  return compiler.build([...candidates])
}

/** The utility class names in generated CSS. */
export function utilityClasses(css: string): string[] {
  const utilities = css.slice(css.indexOf('@layer utilities'))
  return [...utilities.matchAll(/^\s*\.((?:\\.|[\w-])+)/gm)].map((m) => m[1].replace(/\\/g, ''))
}

/** Every .ts/.tsx under src, tests excluded, as paths relative to src. */
export function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)
      ? [relative(SRC, path).split('\\').join('/')]
      : []
  })
}

export const isTailwindSource = (rel: string) => TAILWIND_SOURCES.some((d) => rel.startsWith(d))

/** Every word in every string literal of the scanned folders: a superset of
 *  what Tailwind's own scanner would find there, so whatever it can generate
 *  from them, this generates too. */
export function scannedCandidates(): Set<string> {
  const words = new Set<string>()
  for (const rel of sourceFiles().filter(isTailwindSource)) {
    const src = readFileSync(join(SRC, rel), 'utf8')
    for (const m of src.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) {
      for (const w of (m[1] ?? m[2] ?? m[3] ?? '').split(/\s+/)) if (w) words.add(w)
    }
  }
  return words
}
