import type { WishCooling } from '../../api/wishlist'

function days(n: number): string {
  return `${n} ${n === 1 ? 'day' : 'days'}`
}

/**
 * The cool-off in words, from the served `cooling` alone. The server decides
 * every figure here (days left, days since); this only words them, so the
 * list and anything else that says "cooling off" cannot count differently.
 *
 * `formatDate` is passed in so this stays a pure function of its inputs.
 */
export function coolingText(cooling: WishCooling, formatDate: (iso: string) => string): string {
  if (cooling.until === null) return 'No cool-off'
  if (cooling.days_left > 0) {
    return `Cooling off until ${formatDate(cooling.until)} · ${days(cooling.days_left)} left`
  }
  if (cooling.days_past === null || cooling.days_past === 0) return 'Cool-off ended today'
  return `Cool-off ended ${days(cooling.days_past)} ago`
}
