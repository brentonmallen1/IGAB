/**
 * How long the credits left last at the served monthly cost, in words
 * ("3 months", "over a year"), or null when nothing is spent on a schedule
 * or the balance is unknown. Whole months, rounded down: the balance is
 * what is left now, and a part-month is not a month of checks.
 */
export function monthsOfCredits(remaining: number | null, monthlyCost: number): string | null {
  if (remaining === null || monthlyCost <= 0) return null
  const months = Math.floor(remaining / monthlyCost)
  if (months >= 12) return 'over a year'
  if (months === 0) return 'less than a month'
  return `${months} ${months === 1 ? 'month' : 'months'}`
}
