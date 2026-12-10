/**
 * What a house's or a car's "Value online" section says, as pure functions
 * of served facts. One home for both, so Check now reads the same and the
 * next check is worded the same whichever asset was read.
 */
import type { CheckCadence } from '../../../utils/checkCadence'

export type CheckOutcome =
  | { kind: 'recorded'; text: string }
  | { kind: 'note'; text: string }
  | { kind: 'error'; text: string }
  | { kind: 'read'; text: string }

/**
 * What Check now tells the person, in order of what matters most: a value
 * was recorded (undoable), the register was left alone and why, nothing
 * answered, or the figures were read and nothing new recorded.
 */
export function checkOutcome(
  result: {
    recorded_value: number | null
    register_note: string | null
    /** How many sources answered. */
    landed: number
    /** A short tail for the toast when some failed ("1 site failed"), or null. */
    failed: string | null
    last_error: string | null
  },
  money: (n: number) => string
): CheckOutcome {
  if (result.recorded_value !== null) {
    const tail = result.failed ? ` · ${result.failed}` : ''
    return { kind: 'recorded', text: `Recorded ${money(result.recorded_value)}${tail}` }
  }
  if (result.register_note) return { kind: 'note', text: result.register_note }
  if (result.landed === 0) return { kind: 'error', text: result.last_error ?? 'Nothing answered.' }
  return { kind: 'read', text: 'Read' }
}

/** The Next check fact: Off when nothing is scheduled for this asset. */
export function nextCheckLabel(
  cadence: CheckCadence,
  enabled: boolean,
  nextCheckOn: string | null,
  date: (d: string) => string
): string {
  if (cadence === 'off' || !enabled) return 'Off'
  return nextCheckOn ? date(nextCheckOn) : 'Next run'
}
