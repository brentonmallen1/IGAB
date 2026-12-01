import { compilePattern } from '../../utils/payeeRegex'

/**
 * What stops a payee edit from being saved, as a sentence, or null.
 *
 * Checked on Save rather than by disabling it — the button stays enabled and
 * says what is missing, like every dialog's primary. The pattern check here
 * is the browser's and only catches what JavaScript refuses; Python has the
 * last word, and its refusal comes back through `apiErrorMessage`.
 */
export function payeeEditProblem(name: string, pattern: string): string | null {
  if (!name.trim()) return 'Give the payee a name'
  const trimmed = pattern.trim()
  if (trimmed && compilePattern(trimmed) === null) {
    return 'That match pattern is not a valid regular expression'
  }
  return null
}
