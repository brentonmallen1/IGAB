import type { BankMatch } from '../types'

/**
 * What to tell someone when the row they just saved turned out to have a
 * bank copy already in the register.
 *
 * One row appears where they may expect two, or two rows are marked as a
 * possible duplicate; either way something happened that they did not ask
 * for by name, and saying nothing is how a merge reads as a lost row.
 */
export function bankMatchMessage(match: BankMatch | null | undefined): string | null {
  if (!match) return null
  if (match.action === 'merged') {
    return "Matched to your bank's copy. The two are one row now."
  }
  return 'This may be the same as a row from your bank. Both are marked in the register.'
}
