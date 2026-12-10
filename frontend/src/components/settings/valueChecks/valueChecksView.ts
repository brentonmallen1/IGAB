/**
 * What the Settings panels for reading values online (Property values, Car
 * values) say about a service's credits and schedule. One module for both:
 * every figure is served, and these only put it in words.
 */
import type { CheckCadence } from '../../../utils/checkCadence'
import { upperFirst } from '../../../utils/upperFirst'
import type { KeySource } from '../../../types'

/** The account has nothing left: checks are refused until the credits renew. */
export function creditsSpent(remaining: number | null): boolean {
  return remaining !== null && remaining <= 0
}

/**
 * How long the credits left last at the served monthly cost, in words
 * ("3 months", "over a year"), or null when nothing is spent on a schedule,
 * the balance is unknown, or none is left (`creditsSpent` says that instead —
 * "lasts less than a month" read as if some were left). Whole months,
 * rounded down: the balance is what is left now, and a part-month is not a
 * month of checks.
 */
export function monthsOfCredits(remaining: number | null, monthlyCost: number): string | null {
  if (remaining === null || monthlyCost <= 0 || creditsSpent(remaining)) return null
  const months = Math.floor(remaining / monthlyCost)
  if (months >= 12) return 'over a year'
  if (months === 0) return 'less than a month'
  return `${months} ${months === 1 ? 'month' : 'months'}`
}

/**
 * The nav's one-word fact for a value-checking section: whether a key is
 * set up, and how often it reads.
 */
export function checksHint(settings: { key_source: KeySource; cadence: CheckCadence }): string {
  if (settings.key_source === 'none') return 'Not set up'
  if (settings.cadence === 'off') return 'Off'
  return upperFirst(settings.cadence)
}
