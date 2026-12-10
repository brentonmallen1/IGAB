import type { CheckCadence } from '../../../utils/checkCadence'
import { CHECK_CADENCE_OPTIONS } from '../../../utils/checkCadence'
import { Field, SegmentedControl } from '../../ui'

interface Props {
  cadence: CheckCadence
  /** Served: credits a month at this cadence, and credits a check. */
  monthlyCost: number
  checkCost: number
  /** What is read, singular and plural: ['house', 'houses']. */
  noun: [string, string]
  /** How many are tracked. */
  tracked: number
  onChange: (cadence: CheckCadence) => void
}

/**
 * How often a value-checking panel reads its assets, and what that costs —
 * the Property values and Car values row, said once.
 */
export function CheckCadenceField({
  cadence,
  monthlyCost,
  checkCost,
  noun,
  tracked,
  onChange,
}: Props) {
  const [one, many] = noun
  return (
    <Field
      inline="desktop"
      group
      className="settings-field"
      label="Check"
      hint={
        cadence === 'off'
          ? `Nothing is read on a schedule. Check now on a ${one} still works.`
          : `About ${monthlyCost} credits a month: ${checkCost} a check, ${tracked} ${tracked === 1 ? one : many} tracked.`
      }
    >
      <SegmentedControl
        label={`How often ${many} are read`}
        value={cadence}
        onValueChange={onChange}
        options={CHECK_CADENCE_OPTIONS}
      />
    </Field>
  )
}
