/**
 * How often something is read from another site: a wishlist item's price
 * watch and a house's online value. One spelling for both, as on the server
 * (`domain/dates.py` CHECK_CADENCES); the two forms each kept their own type
 * and option list before.
 */
export type CheckCadence = 'off' | 'daily' | 'weekly' | 'monthly'

export const CHECK_CADENCE_OPTIONS: { value: CheckCadence; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]
