import { describe, expect, it } from 'vitest'
import { payeeEditProblem } from './payeeEdit'

describe('payeeEditProblem', () => {
  it('lets a named payee with no pattern through', () => {
    expect(payeeEditProblem('Corner Grocer', '')).toBeNull()
    expect(payeeEditProblem('Corner Grocer', '   ')).toBeNull()
  })

  it('lets a pattern the browser compiles through', () => {
    expect(payeeEditProblem('Paycheck', '^ACH DEPOSIT PAYROLL ')).toBeNull()
  })

  it('names a blank name instead of closing the editor on it', () => {
    // Save used to skip the request and close: the pattern typed a moment
    // earlier was discarded without a word.
    expect(payeeEditProblem('  ', '^ACH')).toBe('Give the payee a name')
  })

  it('names a pattern that does not compile', () => {
    expect(payeeEditProblem('Paycheck', '([bad')).toBe(
      'That match pattern is not a valid regular expression'
    )
  })
})
