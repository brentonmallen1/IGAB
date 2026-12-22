import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * A waiting service worker kept serving the previous build on every normal
 * reload until someone pressed Update, so a fix that had shipped still needed
 * a hard refresh to reach the page. The new worker must take over as soon as
 * it is fetched. Read as text: importing the config would run the plugins.
 */
const config = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../vite.config.ts'),
  'utf8'
)

describe('the service worker build options', () => {
  it.each(['skipWaiting', 'clientsClaim', 'cleanupOutdatedCaches'])('turns on %s', (option) => {
    expect(config).toMatch(new RegExp(`\\b${option}:\\s*true\\b`))
  })
})
